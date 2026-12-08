// Independent verification: runs entirely in the browser.
// 1. sha256 of the bundle bytes is computed locally (WebCrypto), not taken from the API.
// 2. The anchor tx is read straight from a public CKB testnet node with CCC, not through the Keepwood API.
import { ccc } from "@ckb-ccc/core";

const MAGIC_HEX = "4b574431"; // "KWD1"

let client: ccc.Client | null = null;
function ckb(): ccc.Client {
  if (!client) client = new ccc.ClientPublicTestnet();
  return client;
}

export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const d = await crypto.subtle.digest("SHA-256", bytes as BufferSource);
  return Array.from(new Uint8Array(d), (b) => b.toString(16).padStart(2, "0")).join("");
}

export interface VerifyResult {
  localHash: string;
  expectedHash?: string;
  txFound: boolean;
  txStatus?: string;
  blockNumber?: string;
  outputIndex: number; // -1 when no output carries the anchor
  outputData: string[];
  match: boolean;
}

export async function verifyAnchor(bundleBytes: Uint8Array, txHash: string, expectedHash?: string): Promise<VerifyResult> {
  const localHash = await sha256Hex(bundleBytes);
  const res = await ckb().getTransaction(txHash);
  if (!res) return { localHash, expectedHash, txFound: false, outputIndex: -1, outputData: [], match: false };
  const outputData = res.transaction.outputsData.map((d) => d.toString());
  const want = ("0x" + MAGIC_HEX + localHash).toLowerCase();
  const outputIndex = outputData.findIndex((d) => d.toLowerCase() === want);
  return {
    localHash,
    expectedHash,
    txFound: true,
    txStatus: res.status,
    blockNumber: res.blockNumber != null ? res.blockNumber.toString() : undefined,
    outputIndex,
    outputData,
    match: outputIndex >= 0 && res.status === "committed",
  };
}
