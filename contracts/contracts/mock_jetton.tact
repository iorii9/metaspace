message(0x7362d09c) JettonTransferNotification {
    queryId: Int as uint64;
    amount: Int as coins;
    sender: Address;
    forwardPayload: Slice as remaining;
}

message(0x178d4519) JettonInternalTransfer {
    queryId: Int as uint64;
    amount: Int as coins;
    from: Address;
    responseDestination: Address;
    forwardTonAmount: Int as coins;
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

message(0x595f07bc) JettonBurn {
    queryId: Int as uint64;
    amount: Int as coins;
    responseDestination: Address;
    customPayload: Cell?;
}

message(0x4d494e54) MintTokens {
    amount: Int as coins;
}

message(0x7bdd97de) JettonBurnNotification {
    queryId: Int as uint64;
    amount: Int as coins;
    sender: Address;
    responseDestination: Address;
}

contract MockJettonWallet {
    master: Address;
    owner: Address;
    balance: Int as coins;

    init(owner: Address, master: Address) {
        self.owner = owner;
        self.master = master;
        self.balance = 0;
    }

    receive(msg: MintTokens) {
        require(sender() == self.owner, "only owner");
        self.balance += msg.amount;
    }

    receive(msg: JettonTransfer) {
        require(sender() == self.owner, "only owner");
        require(self.balance >= msg.amount, "insufficient balance");
        self.balance -= msg.amount;
        let destInit = initOf MockJettonWallet(msg.destination, self.master);
        send(SendParameters{
            to: contractAddress(destInit),
            value: msg.forwardTonAmount + ton("0.05"),
            mode: SendDefaultMode,
            code: destInit.code,
            data: destInit.data,
            body: JettonInternalTransfer{
                queryId: msg.queryId,
                amount: msg.amount,
                from: self.owner,
                responseDestination: msg.responseDestination,
                forwardTonAmount: msg.forwardTonAmount,
                forwardPayload: msg.forwardPayload
            }.toCell()
        });
    }

    receive(msg: JettonInternalTransfer) {
        self.balance += msg.amount;
        if (msg.forwardTonAmount > 0) {
            send(SendParameters{
                to: self.owner,
                value: msg.forwardTonAmount,
                mode: SendDefaultMode,
                body: JettonTransferNotification{
                    queryId: msg.queryId,
                    amount: msg.amount,
                    sender: msg.from,
                    forwardPayload: msg.forwardPayload
                }.toCell()
            });
        }
    }

    receive(msg: JettonBurn) {
        require(sender() == self.owner, "only owner");
        require(self.balance >= msg.amount, "insufficient balance");
        self.balance -= msg.amount;
        send(SendParameters{
            to: msg.responseDestination,
            value: ton("0.01"),
            mode: SendDefaultMode,
            body: JettonBurnNotification{
                queryId: msg.queryId,
                amount: msg.amount,
                sender: self.owner,
                responseDestination: msg.responseDestination
            }.toCell()
        });
    }

    get fun balance(): Int {
        return self.balance;
    }

    get fun ownerAddress(): Address {
        return self.owner;
    }

    get fun masterAddress(): Address {
        return self.master;
    }
}
