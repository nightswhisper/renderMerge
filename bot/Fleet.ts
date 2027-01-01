// Replace FleetAutoBot src/fleet/Fleet.ts with this file, then redeploy every bot.
import Currencies from '@tf2autobot/tf2-currencies';
import { TradeOffer } from '@tf2autobot/tradeoffer-manager';
import SteamID from 'steamid';
import log from '../lib/logger';

// eslint-disable-next-line @typescript-eslint/no-var-requires
const gate = require('./gate.js');

const BLOCKED_COMMANDS = new Set([
    'add',
    'addbulk',
    'update',
    'updatebulk',
    'remove',
    'removebulk',
    'autoadd',
    'stopautoadd',
    'ppu',
    'pricecheck',
    'pricecheckall',
    'updaterepo',
    'refreshlist'
]);

const TRADE_COMMANDS = new Set(['buy', 'b', 'sell', 's', 'buycart', 'sellcart']);

type Move = {
    id: number;
    kind: string;
    from: string;
    to: string;
    sku: string;
    count: number;
    ref: number;
    role: string;
};

export default class Fleet {
    private link: any = null;
    private listings: any[] = [];
    private blacklist = new Set<string>();
    private moves: Move[] = [];
    private keyRef = 0;
    private buyCap: number | null = null;
    private ready = false;
    private seq = 0;
    private waiters = new Map<number, (action: string) => void>();
    private sentMoves = new Set<number>();
    private sendingMove = false;
    private ourId = '';

    constructor(private readonly bot: any) {
        this.bot.fleetControlsListings = true;
    }

    start(): void {
        const url = process.env.MANAGER_URL || '';
        const token = process.env.MANAGER_TOKEN || '';
        this.bot.fleetControlsListings = true;
        if (!url || !token) {
            log.error('MANAGER_URL and MANAGER_TOKEN are required. Refusing to trade until they are set.');
            return;
        }
        this.bot.fleetControlsListings = true;
        const options = this.bot.options;
        if (options.miscSettings && options.miscSettings.weaponsAsCurrency) {
            options.miscSettings.weaponsAsCurrency.enable = false;
        }
        if (options.offerReceived && options.offerReceived.invalidItems) {
            options.offerReceived.invalidItems.givePrice = false;
            options.offerReceived.invalidItems.autoAcceptOverpay = false;
        }
        this.ourId = this.bot.client.steamID.getSteamID64();
        const WebSocket = require('ws');
        const steamids = String(process.env.BOT_STEAMIDS || '')
            .split(',')
            .map(id => id.trim())
            .filter(Boolean);
        this.bots = new Set(steamids.length ? steamids : [this.ourId]);
        for (const id of this.bots) {
            if (id === this.ourId) continue;
            try {
                this.bot.client.addFriend(id);
            } catch (err) {
                log.warn(`fleet could not add bot friend ${id}`, err);
            }
        }
        this.connect(WebSocket, url, token);
        setInterval(() => {
            this.pushState();
            this.sendMoves();
        }, 60 * 1000);
    }

    private bots = new Set<string>();

    private connect(WebSocket: any, url: string, token: string): void {
        const ws = new WebSocket(url);
        this.link = { ws, open: false };
        ws.on('open', () => {
            this.link.open = true;
            ws.send(JSON.stringify({ type: 'hello', token, steamid: this.ourId, name: this.bot.options.steamAccountName || this.ourId }));
            this.pushState();
        });
        ws.on('message', (raw: Buffer) => {
            let msg: any;
            try {
                msg = JSON.parse(raw.toString());
            } catch (err) {
                return;
            }
            if (msg.type === 'sync') this.onSync(msg);
            if (msg.type === 'price') this.onPrice(msg);
            if (msg.type === 'blacklist' || msg.type === 'block') this.block(String(msg.steamid || ''));
            if (msg.type === 'offer-result') {
                const done = this.waiters.get(Number(msg.id));
                if (done) {
                    this.waiters.delete(Number(msg.id));
                    done(String(msg.action || 'error'));
                }
            }
        });
        ws.on('close', () => {
            this.link.open = false;
            setTimeout(() => this.connect(WebSocket, url, token), 5000);
        });
        ws.on('error', () => {
            this.link.open = false;
        });
    }

    private send(body: any): void {
        if (this.link && this.link.open) this.link.ws.send(JSON.stringify(body));
    }

    private onSync(msg: any): void {
        this.listings = Array.isArray(msg.listings) ? msg.listings : [];
        this.keyRef = Number(msg.keyRef) || this.keyRef;
        if (typeof msg.buyCap === 'number') this.buyCap = msg.buyCap;
        this.moves = Array.isArray(msg.moves) ? msg.moves : [];
        this.blacklist = new Set((msg.blacklist || []).map((id: string) => String(id)));
        this.ready = true;
        for (const id of this.blacklist) this.block(id);
        this.applyPricelist().catch(err => log.error('fleet pricelist', err));
        this.applyListings().catch(err => log.error('fleet listings', err));
        this.sendMoves();
        this.pushState();
    }

    // A restart wipes the bot's disk. This message is the only price update until the next sync.
    private onPrice(msg: any): void {
        const listing = msg && msg.listing;
        if (!listing || !listing.sku) return;
        if (Number(msg.keyRef) > 0) this.keyRef = Number(msg.keyRef);
        if (typeof msg.buyCap === 'number') this.buyCap = msg.buyCap;
        const index = this.listings.findIndex(row => row && row.sku === listing.sku);
        if (index < 0) return;
        this.listings[index] = listing;
        this.applyPricelist().catch(err => log.error('fleet pricelist', err));
        this.applyListings(listing.sku).catch(err => log.error('fleet listings', err));
    }

    private block(steamid: string): void {
        if (!steamid || this.bots.has(steamid) || steamid === this.ourId) return;
        this.blacklist.add(steamid);
        if (typeof this.bot.client.blockUser === 'function') {
            this.bot.client.blockUser(new SteamID(steamid), () => undefined);
        }
    }

    private currencies(ref: number): { keys: number; metal: number } {
        const scrap = gate.toScrap(ref);
        const keyScrap = gate.toScrap(this.keyRef);
        const split = gate.splitPayment(scrap, keyScrap);
        return { keys: split.keys, metal: gate.fromScrap(split.metalScrap) };
    }

    private async applyPricelist(): Promise<void> {
        const priced = this.bot.pricelist;
        if (!priced || typeof priced.removeAll !== 'function') return;
        priced.removeAll();
        for (const row of this.listings) {
            const buyRef = gate.floorBuy(row);
            const sellRef = gate.ceilSell(row);
            if (!(buyRef > 0) && !(sellRef > 0)) continue;
            const hasBuy = !!(row.buy && buyRef > 0);
            const hasSell = sellRef > 0;
            const intent = hasBuy && hasSell ? 2 : hasBuy ? 0 : 1;
            try {
                await priced.addPrice({
                    entryData: {
                        sku: row.sku,
                        enabled: true,
                        autoprice: false,
                        min: 0,
                        max: Number(row.max) > 0 ? Number(row.max) : 1,
                        intent,
                        buy: this.currencies(hasBuy ? buyRef : sellRef),
                        sell: this.currencies(hasSell ? sellRef : buyRef),
                        promoted: 0,
                        group: null,
                        note: {
                            buy: row.buy && row.buy.note ? String(row.buy.note).slice(0, 200) : null,
                            sell: row.sells && row.sells[0] && row.sells[0].note ? String(row.sells[0].note).slice(0, 200) : null
                        }
                    },
                    emitChange: false
                });
            } catch (err) {
                log.warn(`fleet did not price ${row.sku}: ${(err as Error).message}`);
            }
        }
    }

    private skuOf(item: any): string {
        const schema = this.bot.schemaManager.schema;
        const parsed = item.getSKU(schema, false, false, false, false, []);
        return parsed.sku;
    }

    private parseSide(items: any[]): { goods: any[]; pure: any } {
        const goods: any[] = [];
        const pure = { keys: 0, refined: 0, reclaimed: 0, scrap: 0 };
        for (const item of items || []) {
            let sku = '';
            try {
                sku = this.skuOf(item);
            } catch (err) {
                goods.push({ sku: '', assetid: String(item.assetid || item.id || ''), sheen: null, effect: null });
                continue;
            }
            if (sku === '5021;6') pure.keys += 1;
            else if (sku === '5002;6') pure.refined += 1;
            else if (sku === '5001;6') pure.reclaimed += 1;
            else if (sku === '5000;6') pure.scrap += 1;
            else {
                const lines = (item.descriptions || []).map((row: any) => row.value);
                const combo = gate.readCombo({ lines, attributes: item.attributes });
                goods.push({
                    sku,
                    assetid: String(item.assetid || item.id),
                    sheen: combo.sheen,
                    effect: combo.effect
                });
            }
        }
        return { goods, pure };
    }

    async onOffer(offer: TradeOffer): Promise<{ action: 'accept' | 'decline'; reason: string } | null> {
        if (!this.ready) return { action: 'decline', reason: 'FLEET_NOT_READY' };
        const partner = offer.partner.getSteamID64();
        let our: { goods: any[]; pure: any };
        let their: { goods: any[]; pure: any };
        try {
            our = this.parseSide(offer.itemsToGive);
            their = this.parseSide(offer.itemsToReceive);
        } catch (err) {
            return { action: 'decline', reason: 'FLEET_UNREADABLE' };
        }
        const bots = new Set<string>(this.bots);
        for (const row of this.moves) {
            if (row && row.from) bots.add(String(row.from));
            if (row && row.to) bots.add(String(row.to));
        }
        const decision = gate.review({
            partner,
            me: this.ourId,
            blacklist: [...this.blacklist],
            ourBots: [...bots],
            moves: this.moves,
            keyRef: this.keyRef,
            buyCap: this.buyCap,
            listings: this.listings,
            ourGoods: our.goods,
            theirGoods: their.goods,
            ourPure: our.pure,
            theirPure: their.pure
        });
        if (decision.action === 'decline') return { action: 'decline', reason: decision.reason };
        if (decision.reason === 'MOVE_STOCK' || decision.reason === 'MOVE_PURE') {
            offer.data('fleetReport', []);
            return { action: 'accept', reason: decision.reason };
        }
        const verdict = await this.confirm(decision.checks || []);
        const next = gate.afterManager(decision, verdict);
        if (next === 'decline') {
            const reason = verdict === 'block' ? 'FLEET_BLOCK' : verdict === 'error' ? 'FLEET_MANAGER_DOWN' : decision.reason;
            return { action: 'decline', reason };
        }
        if (next === 'accept') {
            offer.data('fleetReport', decision.report || []);
            return { action: 'accept', reason: 'FLEET_PRICE' };
        }
        const askedUs = gate.pureScrap(our.pure, gate.toScrap(this.keyRef));
        if (decision.ourPayScrap > 0 && askedUs > 0 && decision.ourPayScrap > askedUs) {
            offer.data('fleetReport', decision.report || []);
            return { action: 'accept', reason: 'FLEET_PRICE' };
        }
        const sent = await this.sendCounter(offer, our.goods, their.goods, decision);
        if (!sent) {
            this.tell(partner, this.priceText(decision));
        }
        return { action: 'decline', reason: sent ? 'FLEET_COUNTERED' : 'FLEET_COUNTER_FAILED' };
    }

    private async confirm(checks: any[]): Promise<string> {
        let result = 'ok';
        for (const check of checks) {
            const action = await this.ask(check);
            if (action === 'block') return 'block';
            if (action === 'error') result = 'error';
        }
        return result;
    }

    private ask(check: any): Promise<string> {
        if (!this.link || !this.link.open) return Promise.resolve('error');
        const id = ++this.seq;
        return new Promise(resolve => {
            const timer = setTimeout(() => {
                this.waiters.delete(id);
                resolve('error');
            }, 12000);
            this.waiters.set(id, action => {
                clearTimeout(timer);
                resolve(action);
            });
            this.send({
                type: 'offer',
                id,
                partner: check.partner || '',
                sku: check.sku,
                intent: check.intent,
                theirRef: check.theirRef,
                emptySide: !!check.emptySide
            });
        });
    }

    private async sendCounter(offer: TradeOffer, ourGoods: any[], theirGoods: any[], decision: any): Promise<boolean> {
        const pay = decision.pay;
        if (!pay) return false;
        const counter = offer.counter();
        counter.setMessage('This combo has its own price. Here is the right offer.');
        try {
            for (const item of theirGoods) {
                counter.addTheirItem({ appid: 440, contextid: '2', assetid: item.assetid });
            }
            for (const item of ourGoods) {
                counter.addMyItem({ appid: 440, contextid: '2', assetid: item.assetid });
            }
            const ours = decision.ourPayScrap > 0;
            const need = ours ? pay.our : pay.their;
            const pools = ours ? this.ourPureIds() : await this.theirPureIds(offer.partner);
            const picked = gate.pickPure(pools, need);
            if (!picked) return false;
            const add = ours ? counter.addMyItem.bind(counter) : counter.addTheirItem.bind(counter);
            for (const kind of ['keys', 'refined', 'reclaimed', 'scrap']) {
                for (const assetid of picked[kind] || []) add({ appid: 440, contextid: '2', assetid });
            }
        } catch (err) {
            log.warn('fleet counter build failed', err);
            return false;
        }
        counter.data('fleetReport', decision.report || []);
        return this.dispatch(counter);
    }

    private ourPureIds(): any {
        const inventory = this.bot.inventoryManager.getInventory;
        const currencies = inventory.getCurrencies([], true);
        return {
            '5021;6': currencies['5021;6'] || [],
            '5002;6': currencies['5002;6'] || [],
            '5001;6': currencies['5001;6'] || [],
            '5000;6': currencies['5000;6'] || []
        };
    }

    private theirPureIds(partner: SteamID): Promise<any> {
        return new Promise(resolve => {
            this.bot.manager.getUserInventoryContents(partner, 440, '2', true, (err: Error, items: any[]) => {
                if (err || !Array.isArray(items)) return resolve({});
                const pools: any = { '5021;6': [], '5002;6': [], '5001;6': [], '5000;6': [] };
                for (const item of items) {
                    try {
                        const sku = this.skuOf(item);
                        if (pools[sku]) pools[sku].push(String(item.assetid || item.id));
                    } catch (error) {
                        continue;
                    }
                }
                resolve(pools);
            });
        });
    }

    private priceText(decision: any): string {
        if (decision.ourPayScrap > 0) return `I can pay ${gate.fromScrap(decision.ourPayScrap)} ref for that exact combo.`;
        if (decision.theirPayScrap > 0) return `That exact combo is ${gate.fromScrap(decision.theirPayScrap)} ref.`;
        return 'I could not price that offer.';
    }

    private tell(partner: string, text: string): void {
        try {
            this.bot.sendMessage(partner, text);
        } catch (err) {
            log.warn('fleet message failed', err);
        }
    }

    onAccepted(offer: TradeOffer): void {
        const report = offer.data('fleetReport');
        const partner = offer.partner && offer.partner.getSteamID64 ? offer.partner.getSteamID64() : '';
        if (!Array.isArray(report) || !partner) return;
        for (const row of report) {
            this.send({
                type: 'trade',
                accepted: true,
                partner,
                sku: row.sku,
                side: row.side,
                ref: row.ref
            });
        }
    }

    onMessage(steamID: SteamID, message: string): boolean {
        const prefix = typeof this.bot.getPrefix === 'function' ? this.bot.getPrefix(steamID) : '!';
        const text = String(message || '').trim();
        if (!text.startsWith(prefix)) return false;
        const parts = text.slice(prefix.length).trim().split(/\s+/);
        const command = (parts.shift() || '').toLowerCase();
        const rest = parts.join(' ').trim();
        if (BLOCKED_COMMANDS.has(command)) {
            this.bot.sendMessage(steamID, 'The manager sets the pricelist. That command is off.');
            return true;
        }
        if (!TRADE_COMMANDS.has(command)) return false;
        const wanted = rest.toLowerCase();
        const listing = this.listings.find(row => {
            if (!row || !row.killstreak || !wanted) return false;
            const name = String(row.name || '').toLowerCase();
            const sku = String(row.sku || '').toLowerCase();
            return wanted === name || wanted === sku || (name && wanted.startsWith(name + ' ')) || (sku && wanted.startsWith(sku + ' '));
        });
        if (!listing) return false;
        const lines = ['Send a trade offer with the exact kit. The big number on the listing is only the top combo.'];
        if (listing.baseBuyRef > 0) lines.push(`base ${listing.baseBuyRef} ref`);
        for (const combo of listing.combos || []) lines.push(`${combo.effect} + ${combo.sheen}: ${combo.ref} ref`);
        for (const sell of listing.sells || []) {
            if (sell.effect || sell.sheen) lines.push(`selling ${sell.effect} + ${sell.sheen}: ${sell.ref} ref`);
        }
        this.bot.sendMessage(steamID, lines.join('\n').slice(0, 500));
        return true;
    }

    private listingWait: ReturnType<typeof setTimeout> | null = null;

    private async applyListings(onlySku?: string): Promise<void> {
        const manager = this.bot.listingManager;
        if (!manager) return;
        if (!manager.ready) {
            log.warn('fleet listings waiting until backpack.tf is ready');
            if (!this.listingWait) {
                this.listingWait = setTimeout(() => {
                    this.listingWait = null;
                    this.applyListings(onlySku).catch(err => log.error('fleet listings', err));
                }, 15000);
            }
            return;
        }
        const now = Math.floor(Date.now() / 1000);
        const managed = new Set(this.listings.map(row => row.sku));
        const current = Array.isArray(manager.listings) ? manager.listings : [];
        for (const listing of current) {
            if (!listing || typeof listing.getSKU !== 'function') continue;
            const sku = listing.getSKU();
            if (onlySku && sku !== onlySku) continue;
            if (sku && managed.has(sku) && typeof listing.remove === 'function') listing.remove();
        }
        let items: any[] = [];
        try {
            items = await this.loadOurs();
        } catch (err) {
            log.warn('fleet inventory read failed, sell listings skipped', err);
            items = [];
        }
        const bySku = new Map<string, any[]>();
        for (const item of items) {
            try {
                const sku = this.skuOf(item);
                if (!bySku.has(sku)) bySku.set(sku, []);
                bySku.get(sku).push(item);
            } catch (err) {
                continue;
            }
        }
        let queued = 0;
        for (const row of this.listings) {
            if (onlySku && row.sku !== onlySku) continue;
            const owned = bySku.get(row.sku) || [];
            const max = Number(row.max) > 0 ? Number(row.max) : 1;
            if (row.buy && owned.length < max) {
                try {
                    const price = this.currencies(row.buy.ref);
                    manager.createListing({
                        sku: row.sku,
                        intent: 0,
                        time: now,
                        currencies: new Currencies(price),
                        details: String(row.buy.note || `say: !sell ${row.name}`).slice(0, 200)
                    });
                    queued += 1;
                } catch (err) {
                    log.warn(`fleet buy listing failed ${row.sku}`, err);
                }
            }
            if (row.killstreak) {
                for (const item of owned) {
                    try {
                        const lines = (item.descriptions || []).map((desc: any) => desc.value);
                        const combo = gate.readCombo({ lines, attributes: item.attributes });
                        const scrap = gate.sellScrap(row, combo.sheen, combo.effect);
                        if (scrap == null) continue;
                        const sell = (row.sells || []).find((entry: any) => gate.normSheen(entry.sheen) === combo.sheen && gate.normEffect(entry.effect) === combo.effect);
                        manager.createListing({
                            id: String(item.assetid || item.id),
                            intent: 1,
                            time: now,
                            currencies: new Currencies(this.currencies(gate.fromScrap(scrap))),
                            details: String((sell && sell.note) || `say: !buy ${row.name}`).slice(0, 200)
                        });
                        queued += 1;
                    } catch (err) {
                        log.warn(`fleet sell listing failed ${row.sku}`, err);
                    }
                }
            } else if (row.sells && row.sells[0] && owned[0]) {
                try {
                    manager.createListing({
                        id: String(owned[0].assetid || owned[0].id),
                        intent: 1,
                        time: now,
                        currencies: new Currencies(this.currencies(row.sells[0].ref)),
                        details: String(row.sells[0].note || `say: !buy ${row.name}`).slice(0, 200)
                    });
                    queued += 1;
                } catch (err) {
                    log.warn(`fleet sell listing failed ${row.sku}`, err);
                }
            }
        }
        if (!onlySku) log.info(`fleet queued ${queued} backpack.tf listings`);
    }

    private loadOurs(): Promise<any[]> {
        return new Promise((resolve, reject) => {
            this.bot.manager.getUserInventoryContents(this.bot.client.steamID, 440, '2', true, (err: Error, inventory: any[]) => {
                if (err) reject(err);
                else resolve(inventory || []);
            });
        });
    }

    private pushState(): void {
        if (!this.link || !this.link.open) return;
        try {
            const inventory = this.bot.inventoryManager.getInventory;
            const currencies = inventory.getCurrencies([], true);
            const keys = (currencies['5021;6'] || []).length;
            const metal =
                (currencies['5002;6'] || []).length * 9 +
                (currencies['5001;6'] || []).length * 3 +
                (currencies['5000;6'] || []).length;
            const pureRef = gate.fromScrap(keys * gate.toScrap(this.keyRef) + metal);
            const stock: any = {};
            for (const sku of Object.keys(inventory.getItems || {})) {
                if (['5021;6', '5002;6', '5001;6', '5000;6'].includes(sku)) continue;
                stock[sku] = inventory.getItems[sku].length;
            }
            this.send({ type: 'state', pureRef, stock });
        } catch (err) {
            log.warn('fleet state failed', err);
        }
    }

    private sendMoves(): void {
        if (this.sendingMove) return;
        const move = this.moves.find(row => row.role === 'send' && row.from === this.ourId && !this.sentMoves.has(Number(row.id)));
        if (!move) return;
        this.sendingMove = true;
        void this.shipMove(move).finally(() => {
            this.sendingMove = false;
        });
    }

    private moveTries = new Map<number, number>();

    private remindFriends(): void {
        for (const id of this.bots) {
            if (id === this.ourId) continue;
            try {
                this.bot.client.addFriend(id);
            } catch (err) {
                log.warn(`fleet could not add bot friend ${id}`, err);
            }
        }
    }

    private async shipMove(move: Move): Promise<void> {
        const prior = this.priorMove(Number(move.id));
        if (prior === 'done') {
            this.sentMoves.add(Number(move.id));
            this.send({ type: 'move-done', id: move.id, ok: true });
            return;
        }
        if (prior === 'open') {
            this.sentMoves.add(Number(move.id));
            log.warn('fleet move already has an offer out');
            return;
        }
        const active = await this.activeSent();
        if (active !== 0) {
            log.warn('fleet skipped a move because an outgoing offer is already open or could not be checked');
            return;
        }
        this.sentMoves.add(Number(move.id));
        try {
            const ok = await this.sendOneMove(move);
            if (ok !== true) {
                const tries = (this.moveTries.get(Number(move.id)) || 0) + 1;
                this.moveTries.set(Number(move.id), tries);
                if (tries < 12) {
                    this.sentMoves.delete(Number(move.id));
                    this.remindFriends();
                    log.warn(`fleet move ${move.id} not sent yet (${ok === 'later' ? 'inventory' : 'offer'}), trying again`);
                    return;
                }
            }
            this.moveTries.delete(Number(move.id));
            this.send({ type: 'move-done', id: move.id, ok: ok === true });
        } catch (err) {
            log.warn('fleet move failed', err);
            this.send({ type: 'move-done', id: move.id, ok: false });
        }
    }

    private priorMove(moveId: number): 'open' | 'done' | 'none' {
        const poll = this.bot.manager && this.bot.manager.pollData;
        const data = poll && poll.offerData ? poll.offerData : {};
        const sent = poll && poll.sent ? poll.sent : {};
        let done = false;
        for (const id of Object.keys(data)) {
            const row = data[id];
            if (!row || Number(row.fleetMove) !== moveId) continue;
            const state = Number(sent[id]);
            if (state === 2 || state === 9 || state === 11) return 'open';
            if (state === 3) done = true;
        }
        return done ? 'done' : 'none';
    }

    private activeSent(): Promise<number> {
        const manager = this.bot.manager;
        if (!manager || typeof manager.getOffers !== 'function') return Promise.resolve(-1);
        return new Promise(resolve => {
            manager.getOffers(1, (err: Error, sent: any[]) => {
                if (err || !Array.isArray(sent)) return resolve(-1);
                resolve(sent.length);
            });
        });
    }

    private async dispatch(offer: TradeOffer): Promise<boolean> {
        const trades = this.bot.trades;
        if (!trades || typeof trades.sendOffer !== 'function') return false;
        try {
            const status = await trades.sendOffer(offer);
            if (status === 'pending' && typeof trades.acceptConfirmation === 'function') {
                await trades.acceptConfirmation(offer);
            }
            return true;
        } catch (err) {
            log.warn('fleet offer send failed', err);
            return false;
        }
    }

    private async sendOneMove(move: Move): Promise<boolean | 'later'> {
        const offer = this.bot.manager.createOffer(move.to);
        try {
            if (move.kind === 'stock') {
                const inventory = this.bot.inventoryManager && this.bot.inventoryManager.getInventory;
                const groups = inventory && inventory.getItems;
                if (!groups) return 'later';
                const group = groups[move.sku] || [];
                const ids = group.slice(0, Number(move.count) || 0);
                if (ids.length !== (Number(move.count) || 0) || ids.length === 0) return false;
                for (const item of ids) offer.addMyItem({ appid: 440, contextid: '2', assetid: String(item.id || item.assetid) });
            } else if (move.kind === 'pure') {
                const scrap = gate.toScrap(move.ref);
                const split = gate.splitPayment(scrap, gate.toScrap(this.keyRef));
                const need = Object.assign({ keys: split.keys }, gate.metalCounts(split.metalScrap));
                const picked = gate.pickPure(this.ourPureIds(), need);
                if (!picked) return false;
                for (const kind of ['keys', 'refined', 'reclaimed', 'scrap']) {
                    for (const assetid of picked[kind] || []) offer.addMyItem({ appid: 440, contextid: '2', assetid });
                }
            } else {
                return false;
            }
        } catch (err) {
            log.warn('fleet move build failed', err);
            return false;
        }
        offer.data('fleetMove', Number(move.id));
        return this.dispatch(offer);
    }
}
