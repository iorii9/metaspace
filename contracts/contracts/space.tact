const CREATE_UNITS: Int = 3000000000; // 300 Æ, 7 decimals
const BURN_UNITS: Int = 100000000;    // 10 Æ
const HOLD_UNITS: Int = 2900000000;   // 290 Æ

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

message(0x53504352) CreateSpace {
    domain: String;
}

message(0x5356434c) CloseVault {
}

message(0x53565246) VaultRefund {
    domainHash: Int as uint256;
    creator: Address;
}

message(0x53504646) ForceRefund {
    domainHash: Int as uint256;
    creator: Address;
}

message(0x53534a57) SetJettonWallet {
    wallet: Address;
}

message(0xd53276db) Excess {
    queryId: Int as uint64;
}

struct VaultRecord {
    creator: Address;
    domainHash: Int as uint256;
    domain: String;
    vault: Address;
    active: Bool;
    createdAt: Int as uint32;
}

struct VaultInfo {
    creator: Address;
    domainHash: Int as uint256;
    domain: String;
    factory: Address;
    active: Bool;
}

contract SpaceVault {
    creator: Address;
    domainHash: Int as uint256;
    domain: String;
    factory: Address;
    active: Bool;

    init(creator: Address, domainHash: Int as uint256, domain: String, factory: Address) {
        self.creator = creator;
        self.domainHash = domainHash;
        self.domain = domain;
        self.factory = factory;
        self.active = true;
    }

    receive() {
    }

    receive(msg: CloseVault) {
        require(sender() == self.creator || sender() == self.factory, "not allowed to close");
        require(self.active, "vault already closed");
        self.active = false;
        send(SendParameters{
            to: self.factory,
            value: ton("0.03"),
            mode: SendDefaultMode,
            body: VaultRefund{
                domainHash: self.domainHash,
                creator: self.creator
            }.toCell()
        });
    }

    get fun info(): VaultInfo {
        return VaultInfo{
            creator: self.creator,
            domainHash: self.domainHash,
            domain: self.domain,
            factory: self.factory,
            active: self.active
        };
    }
}

contract SpaceFactory {
    owner: Address;
    jettonMaster: Address;
    jettonWallet: Address;
    walletSet: Bool;
    vaults: map<Int, VaultRecord>;

    init(owner: Address, jettonMaster: Address) {
        self.owner = owner;
        self.jettonMaster = jettonMaster;
        self.jettonWallet = owner;
        self.walletSet = false;
    }

    // The jetton master returns the unused gas of the 10 Æ burn to this
    // contract as an `excess` message. Without this receiver it is unhandled
    // (exit code 130), and wallets show the whole creation as failed even
    // though the SpaceVault is already deployed.
    receive(msg: Excess) {
    }

    receive(msg: SetJettonWallet) {
        require(sender() == self.owner, "only owner");
        self.jettonWallet = msg.wallet;
        self.walletSet = true;
    }

    receive(msg: JettonTransferNotification) {
        require(self.walletSet, "jetton wallet is not set");
        require(sender() == self.jettonWallet, "only own jetton wallet");
        if (msg.amount != CREATE_UNITS) {
            self.refund(msg.sender, msg.amount);
            return;
        }
        let fp: Slice = msg.forwardPayload;
        if (fp.loadBit()) {
            fp = fp.loadRef().beginParse();
        }
        let op: Int = fp.preloadUint(32);
        if (op != CreateSpace.opcode()) {
            self.refund(msg.sender, msg.amount);
            return;
        }
        let create = CreateSpace.fromSlice(fp);
        let domainHash: Int = create.domain.hashData();
        let key: Int = self.vaultKey(msg.sender, domainHash);
        if (self.vaults.exists(key)) {
            self.refund(msg.sender, msg.amount);
            return;
        }
        self.createSpace(msg.sender, create.domain, domainHash, key);
    }

    inline fun createSpace(creator: Address, domain: String, domainHash: Int, key: Int) {
        let vaultInit = initOf SpaceVault(creator, domainHash, domain, myAddress());
        let vaultAddr: Address = contractAddress(vaultInit);
        self.vaults.set(key, VaultRecord{
            creator: creator,
            domainHash: domainHash,
            domain: domain,
            vault: vaultAddr,
            active: true,
            createdAt: now()
        });
        send(SendParameters{
            to: vaultAddr,
            value: ton("0.05"),
            mode: SendDefaultMode,
            code: vaultInit.code,
            data: vaultInit.data,
            body: null
        });
        send(SendParameters{
            to: self.jettonWallet,
            value: ton("0.08"),
            mode: SendDefaultMode,
            body: self.burnBody(BURN_UNITS)
        });
    }

    inline fun refund(sender: Address, amount: Int) {
        if (context().value >= ton("0.05")) {
            send(SendParameters{
                to: self.jettonWallet,
                value: ton("0.05"),
                mode: SendDefaultMode,
                body: self.transferBody(amount, sender)
            });
        }
    }

    receive(msg: VaultRefund) {
        let key: Int = self.vaultKey(msg.creator, msg.domainHash);
        let rec: VaultRecord = self.vaults.get(key)!!;
        require(sender() == rec.vault, "only vault can refund");
        require(rec.active, "vault already closed");
        rec.active = false;
        self.vaults.set(key, rec);
        send(SendParameters{
            to: self.jettonWallet,
            value: ton("0.05"),
            mode: SendDefaultMode,
            body: self.transferBody(HOLD_UNITS, rec.creator)
        });
    }

    receive(msg: ForceRefund) {
        require(sender() == self.owner, "only owner");
        let key: Int = self.vaultKey(msg.creator, msg.domainHash);
        let rec: VaultRecord = self.vaults.get(key)!!;
        require(rec.active, "vault already closed");
        send(SendParameters{
            to: rec.vault,
            value: ton("0.02"),
            mode: SendDefaultMode,
            body: CloseVault{}.toCell()
        });
    }

    fun burnBody(amount: Int): Cell {
        return beginCell()
            .storeUint(0x595f07bc, 32)
            .storeUint(0, 64)
            .storeCoins(amount)
            .storeAddress(myAddress())
            .storeUint(0, 1)
            .endCell();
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

    fun vaultKey(creator: Address, domainHash: Int): Int {
        return beginCell().storeAddress(creator).storeUint(domainHash, 256).endCell().hash();
    }

    get fun vault(creator: Address, domainHash: Int): VaultRecord {
        let key: Int = self.vaultKey(creator, domainHash);
        if (self.vaults.exists(key)) {
            return self.vaults.get(key)!!;
        }
        return VaultRecord{
            creator: creator,
            domainHash: domainHash,
            domain: "",
            vault: creator,
            active: false,
            createdAt: 0
        };
    }

    get fun ownerAddress(): Address {
        return self.owner;
    }

    get fun jettonWalletAddress(): Address {
        return self.jettonWallet;
    }
}
