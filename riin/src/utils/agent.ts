import dns, { type LookupAddress, type LookupOptions } from 'node:dns';
import net from 'node:net';
import ipaddr from 'ipaddr.js';
import { Agent, buildConnector } from 'undici';
import type { IPv4, IPv6 } from 'ipaddr.js';
import { StatusError } from '@/utils/status-error.js';

/**
 * IP family を SUMMALY_FAMILY 環境変数から決定する。
 * - '4' → IPv4 のみ
 * - '6' → IPv6 のみ
 * - それ以外（未設定含む）→ システム任せ（undefined）
 */
function ipFamily(): 4 | 6 | undefined {
	const v = process.env.SUMMALY_FAMILY;
	if (v === '4') return 4;
	if (v === '6') return 6;
	return undefined;
}

/** SUMMALY_ALLOW_PRIVATE_IP はテスト用。呼ぶたびに読む（テストが途中で切り替えるため） */
function isPrivateIpAllowed(): boolean {
	return process.env.SUMMALY_ALLOW_PRIVATE_IP === 'true';
}

/**
 * nanasphere: 外へ出してよい IP か（ipaddr.js の range が unicast のものだけ）。
 * got の時代の getResponse と同じ判定。IPv4 射影の IPv6 は IPv4 として見る。
 */
export function isPublicAddress(address: string): boolean {
	let ip: IPv4 | IPv6;
	try {
		ip = ipaddr.parse(address);
	} catch {
		return false;
	}
	if (ip.kind() === 'ipv6' && (ip as IPv6).isIPv4MappedAddress()) {
		ip = (ip as IPv6).toIPv4Address();
	}
	return ip.range() === 'unicast';
}

function privateIpRejected(address: string): StatusError {
	return new StatusError(`Private IP rejected ${address}`, 400, 'Private IP Rejected');
}

/**
 * DNS の解決結果からプライベートな IP を除く lookup。
 * 1 つも残らなければ `Private IP rejected` で失敗させ、接続しない。
 * 実際に接続するのはこの関数が返した IP だけなので、DNS rebinding でも判定と接続先はずれない。
 */
export function guardedLookup(
	hostname: string,
	options: LookupOptions,
	callback: (err: NodeJS.ErrnoException | null, address: string | LookupAddress[], family?: number) => void,
): void {
	const family = ipFamily() ?? options.family;
	dns.lookup(hostname, { ...options, family, all: true }, (err, addresses) => {
		if (err) {
			callback(err, '');
			return;
		}
		let list = addresses;
		if (!isPrivateIpAllowed()) {
			list = addresses.filter(a => isPublicAddress(a.address));
			if (list.length === 0) {
				callback(privateIpRejected(addresses[0]?.address ?? hostname) as unknown as NodeJS.ErrnoException, '');
				return;
			}
		}
		if (options.all === true) {
			callback(null, list);
		} else {
			callback(null, list[0].address, list[0].family);
		}
	});
}

const CONNECT_TIMEOUT_MS = 30 * 1000;

const baseConnector = buildConnector({
	timeout: CONNECT_TIMEOUT_MS,
	// net.connect / tls.connect へそのまま渡る
	lookup: guardedLookup,
} as buildConnector.BuildOptions);

/**
 * IP リテラルの URL（`http://127.0.0.1/` など）は lookup を通らないので、ここで判定する。
 */
const guardedConnector: buildConnector.connector = (options, callback) => {
	const host = options.hostname.replace(/^\[(.*)\]$/, '$1');
	if (net.isIP(host) !== 0 && !isPrivateIpAllowed() && !isPublicAddress(host)) {
		callback(privateIpRejected(host), null);
		return;
	}
	baseConnector(options, callback);
};

const keepAlive = {
	keepAliveTimeout: 10 * 1000,
	keepAliveMaxTimeout: 30 * 1000,
};

/**
 * 取得に使う dispatcher（keep-alive、プライベート IP を接続の前に拒否する）。
 * 外から `setAgent({ dispatcher })` が渡されたときは、そちらを使う（プライベート IP の判定もしない。got の時代と同じ）。
 */
export const defaultDispatcher = new Agent({
	...keepAlive,
	connect: guardedConnector,
});

/**
 * 自分で設定した宛先（Workers の proxy）に使う dispatcher。プライベート IP の判定はしない。
 */
export const plainDispatcher = new Agent({
	...keepAlive,
	connect: { timeout: CONNECT_TIMEOUT_MS },
});

/**
 * テスト後の cleanup などでソケットを明示的に閉じたい場合に呼ぶ。
 */
export function destroyDefaultAgents(): void {
	void defaultDispatcher.destroy().catch(() => { /* noop */ });
	void plainDispatcher.destroy().catch(() => { /* noop */ });
}
