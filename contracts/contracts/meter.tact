// MetaspaceMeter: prepaid Æ for voice. The balance lives on-chain; the
// voice relay (operator) debits 1 Æ/min while a microphone session is live.
// Toggling the microphone never needs a wallet signature.
//
//   Charge (TEP-74 transfer + Charge payload) -> credit[room, sender] += amount
//   Debit (operator only)                    -> credit -= amount, revenue += amount
//   GrantCredit (owner only)                 -> migrate old balances into this meter
//   Withdraw                                 -> balance minus 5% fee to the user
//   Sweep (owner only)                       -> revenue to the owner
//
// Nonces make Debit idempotent: a retried relay transaction is a no-op.

const MIN_CHARGE: Int = 100000000;      // 10 Æ
const WITHDRAW_FEE_BPS: Int = 500;      // 5% withdrawal commission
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

message(0x53504542) Debit {
    room: String;
    user: Address;
    amount: Int as coins;
    nonce: Int as uint64;
}

message(0x53534d43) GrantCredit {
    room: String;
    user: Address;
    amount: Int as coins;
}

message(0x53535750) Sweep {
}

message(0x53534a57) SetJettonWallet {
    wallet: Address;
}

contract MetaspaceMeter {
    owner: Address;
    jettonWallet: Address;
    walletSet: Bool;
    credits: map<Int, Int>;
    nonces: map<Int, Int>;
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

    receive(msg: Debit) {
        require(sender() == self.owner, "only operator");
        self.checkRoom(msg.room);
        require(msg.amount > 0, "zero debit");
        let key: Int = self.creditKey(msg.room, msg.user);
        require(self.credits.exists(key), "no credit");
        let balance: Int = self.credits.get(key)!!;
        require(balance >= msg.amount, "insufficient credit");
        let lastNonce: Int = 0;
        if (self.nonces.exists(key)) {
            lastNonce = self.nonces.get(key)!!;
        }
        if (msg.nonce <= lastNonce) {
            return;
        }
        self.nonces.set(key, msg.nonce);
        self.credits.set(key, balance - msg.amount);
        self.revenue += msg.amount;
    }

    receive(msg: GrantCredit) {
        require(sender() == self.owner, "only owner");
        self.checkRoom(msg.room);
        require(msg.amount > 0, "zero grant");
        let key: Int = self.creditKey(msg.room, msg.user);
        let balance: Int = 0;
        if (self.credits.exists(key)) {
            balance = self.credits.get(key)!!;
        }
        self.credits.set(key, balance + msg.amount);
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

    get fun balanceOf(key: Int): Int {
        if (self.credits.exists(key)) {
            return self.credits.get(key)!!;
        }
        return 0;
    }

    get fun nonceOf(key: Int): Int {
        if (self.nonces.exists(key)) {
            return self.nonces.get(key)!!;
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
