// MetaspaceLedger: one on-chain cashier for every room.
//
// TON Storage can serve the app without the Metaspace web server; this
// contract keeps the parts that must survive that outage: prepaid Æ for a
// room, 1 Æ chat messages, and a speaking lease that anyone can read.
// Messages are deliberately not stored here: a successful Chat transaction is
// the public message record, and the client reads it from the chain indexer.
//
// Money flow:
//   Charge (TEP-74 transfer + Charge payload) -> credit[room, sender] += amount
//   Chat   -> credit -= 1 Æ (a message shorter than 400 bytes; not stored)
//   Speak  -> converts the whole room credit into whole minutes at 1 Æ/min
//   StopSpeaking -> refunds unused whole minutes back to the credit
//   Withdraw -> sends the remaining credit minus 5% fee back, fee to owner
//
// The contract's own Æ jetton wallet address is set by the owner right after
// deployment (it depends on the contract address, so it cannot be in init).

const MIN_CHARGE: Int = 100000000;      // 10 Æ (jetton decimals = 7)
const CHAT_PRICE: Int = 10000000;       // 1 Æ per message
const SPEAK_PRICE_MIN: Int = 10000000;  // 1 Æ per minute
const WITHDRAW_FEE_BPS: Int = 500;      // 5% withdrawal commission
const MAX_TEXT_BITS: Int = 3200;        // 400 UTF-8 bytes
const MAX_ROOM_BITS: Int = 640;         // 80 UTF-8 bytes

message(0x7362d09c) JettonTransferNotification {
    queryId: Int as uint64;
    amount: Int as coins;
    sender: Address;
    forwardPayload: Slice as remaining;
}

message(0x0f8a7ea5) JettonTransfer {
    queryId: Int as uint64;
    amount: Int as coins;
    destination: Address;
    responseDestination: Address;
    customPayload: Cell?;
    forwardTonAmount: Int as coins;
    forwardPayload: Slice as remaining;
}

message(0x53504347) Charge {
    room: String;
}

message(0x53505744) Withdraw {
    room: String;
}

message(0x53504348) Chat {
    room: String;
    text: String;
}

message(0x53505350) Speak {
    room: String;
}

message(0x53505354) StopSpeaking {
    room: String;
}

message(0x53535750) Sweep {
}

message(0x53534a57) SetJettonWallet {
    wallet: Address;
}

contract MetaspaceLedger {
    owner: Address;
    jettonWallet: Address;
    walletSet: Bool;
    credits: map<Int, Int>;
    speaking: map<Int, Int>;
    revenue: Int;

    init(owner: Address) {
        self.owner = owner;
        self.jettonWallet = owner;
        self.walletSet = false;
        self.revenue = 0;
    }

    receive() {
    }

    receive(msg: SetJettonWallet) {
        require(sender() == self.owner, "only owner");
        self.jettonWallet = msg.wallet;
        self.walletSet = true;
    }

    receive(msg: JettonTransferNotification) {
        require(self.walletSet, "jetton wallet is not set");
        require(sender() == self.jettonWallet, "only own jetton wallet");
        if (msg.amount < MIN_CHARGE) {
            self.refund(msg.sender, msg.amount);
            return;
        }
        let fp: Slice = msg.forwardPayload;
        if (fp.loadBit()) {
            fp = fp.loadRef().beginParse();
        }
        if (fp.preloadUint(32) != Charge.opcode()) {
            self.refund(msg.sender, msg.amount);
            return;
        }
        let charge = Charge.fromSlice(fp);
        self.checkRoom(charge.room);
        let key: Int = self.creditKey(charge.room, msg.sender);
        let balance: Int = 0;
        if (self.credits.exists(key)) {
            balance = self.credits.get(key)!!;
        }
        self.credits.set(key, balance + msg.amount);
    }

    receive(msg: Chat) {
        self.checkRoom(msg.room);
        self.checkText(msg.text);
        let key: Int = self.creditKey(msg.room, sender());
        require(self.credits.exists(key), "no credit");
        let balance: Int = self.credits.get(key)!!;
        require(balance >= CHAT_PRICE, "not enough Æ for a message");
        self.credits.set(key, balance - CHAT_PRICE);
        self.revenue += CHAT_PRICE;
    }

    receive(msg: Speak) {
        self.checkRoom(msg.room);
        let key: Int = self.creditKey(msg.room, sender());
        require(self.credits.exists(key), "no credit");
        let balance: Int = self.credits.get(key)!!;
        let minutes: Int = balance / SPEAK_PRICE_MIN;
        require(minutes >= 1, "need at least 1 Æ to speak");
        let cost: Int = minutes * SPEAK_PRICE_MIN;
        self.credits.set(key, balance - cost);
        self.revenue += cost;
        let spkKey: Int = self.speakKey(msg.room, sender());
        let previous: Int = 0;
        if (self.speaking.exists(spkKey)) {
            previous = self.speaking.get(spkKey)!!;
        }
        let base: Int = max(previous, now());
        self.speaking.set(spkKey, base + minutes * 60);
    }

    receive(msg: StopSpeaking) {
        self.checkRoom(msg.room);
        let spkKey: Int = self.speakKey(msg.room, sender());
        if (self.speaking.exists(spkKey)) {
            let expiry: Int = self.speaking.get(spkKey)!!;
            if (expiry > now()) {
                let unusedMinutes: Int = (expiry - now()) / 60;
                if (unusedMinutes > 0) {
                    let refund: Int = unusedMinutes * SPEAK_PRICE_MIN;
                    require(self.revenue >= refund, "revenue underflow");
                    let key: Int = self.creditKey(msg.room, sender());
                    let balance: Int = 0;
                    if (self.credits.exists(key)) {
                        balance = self.credits.get(key)!!;
                    }
                    self.credits.set(key, balance + refund);
                    self.revenue -= refund;
                }
            }
            self.speaking.del(spkKey);
        }
    }

    receive(msg: Withdraw) {
        self.checkRoom(msg.room);
        require(context().value >= ton("0.16"), "not enough TON for two transfers");
        let key: Int = self.creditKey(msg.room, sender());
        require(self.credits.exists(key), "no credit");
        let balance: Int = self.credits.get(key)!!;
        require(balance > 0, "empty credit");
        let fee: Int = balance * WITHDRAW_FEE_BPS / 10000;
        let net: Int = balance - fee;
        self.credits.del(key);
        send(SendParameters{
            to: self.jettonWallet,
            value: ton("0.08"),
            mode: SendDefaultMode,
            body: self.transferBody(net, sender())
        });
        if (fee > 0) {
            send(SendParameters{
                to: self.jettonWallet,
                value: ton("0.08"),
                mode: SendDefaultMode,
                body: self.transferBody(fee, self.owner)
            });
        }
    }

    receive(msg: Sweep) {
        require(sender() == self.owner, "only owner");
        require(context().value >= ton("0.1"), "not enough TON for sweep");
        let amount: Int = self.revenue;
        require(amount > 0, "no revenue");
        self.revenue = 0;
        send(SendParameters{
            to: self.jettonWallet,
            value: ton("0.08"),
            mode: SendDefaultMode,
            body: self.transferBody(amount, self.owner)
        });
    }

    inline fun checkRoom(room: String) {
        let bits: Int = room.asSlice().bits();
        require(bits > 0, "empty room");
        require(bits <= MAX_ROOM_BITS, "room name is too long");
    }

    inline fun checkText(text: String) {
        let bits: Int = text.asSlice().bits();
        require(bits > 0, "empty message");
        require(bits <= MAX_TEXT_BITS, "message is too long");
    }

    inline fun refund(to: Address, amount: Int) {
        send(SendParameters{
            to: self.jettonWallet,
            value: ton("0.05"),
            mode: SendDefaultMode,
            body: self.transferBody(amount, to)
        });
    }

    fun transferBody(amount: Int, destination: Address): Cell {
        return beginCell()
            .storeUint(0x0f8a7ea5, 32)
            .storeUint(0, 64)
            .storeCoins(amount)
            .storeAddress(destination)
            .storeAddress(myAddress())
            .storeUint(0, 1)
            .storeCoins(0)
            .storeUint(0, 1)
            .endCell();
    }

    fun creditKey(room: String, user: Address): Int {
        return beginCell()
            .storeUint(room.hashData(), 256)
            .storeAddress(user)
            .endCell()
            .hash();
    }

    fun speakKey(room: String, user: Address): Int {
        return beginCell()
            .storeUint(1, 8)
            .storeUint(room.hashData(), 256)
            .storeAddress(user)
            .endCell()
            .hash();
    }

    get fun balanceOf(key: Int): Int {
        if (self.credits.exists(key)) {
            return self.credits.get(key)!!;
        }
        return 0;
    }

    get fun speakingUntil(key: Int): Int {
        if (self.speaking.exists(key)) {
            return self.speaking.get(key)!!;
        }
        return 0;
    }

    get fun revenue(): Int {
        return self.revenue;
    }

    get fun ownerAddress(): Address {
        return self.owner;
    }

    get fun jettonWalletAddress(): Address {
        return self.jettonWallet;
    }
}
