import {
  recoverTypedDataSigner,
  type EIP712Domain,
  type TypeDefinitions,
  type TypedDataOptions,
} from '@casper-ecosystem/casper-eip-712';
import { Deploy, HttpHandler, RpcClient, Transaction } from 'casper-js-sdk';
import { getRequiredAmount, type PaymentRequirements } from './types.js';

export interface CasperTypedData {
  domain: EIP712Domain;
  types: TypeDefinitions;
  primaryType: string;
  message: Record<string, unknown>;
  options?: TypedDataOptions;
}

export interface CasperAuthorization {
  typedData: CasperTypedData;
  signature: Uint8Array;
  rawSignature: string;
  settlementPayload: Record<string, unknown>;
  from?: string;
  to?: string;
  value?: string;
  validAfter?: number;
  validBefore?: number;
  nonce?: string;
}

export interface CasperSettlementParams {
  network: 'casper' | 'casper-testnet';
  authorization: CasperAuthorization;
  signature: string;
  facilitatorPrivateKey: string;
  expectedRecipient?: string;
  expectedAmount?: string;
}

export interface CasperSettlementResult {
  success: boolean;
  transactionHash?: string;
  payer?: string;
  errorMessage?: string;
  executionStatus?: 'processed' | 'failed';
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function normalizeHex(value: string): string {
  return value.startsWith('0x') ? value.toLowerCase() : `0x${value.toLowerCase()}`;
}

function normalizeHex32(value: unknown): string | null {
  if (typeof value !== 'string') {
    return null;
  }
  const clean = value.startsWith('0x') ? value.slice(2) : value;
  if (!/^[a-fA-F0-9]{64}$/.test(clean)) {
    return null;
  }
  return `0x${clean.toLowerCase()}`;
}

function toBigInt(value: unknown): bigint | null {
  if (typeof value === 'bigint') return value;
  if (typeof value === 'number' && Number.isFinite(value)) return BigInt(Math.floor(value));
  if (typeof value === 'string') {
    try {
      if (/^\d+$/.test(value)) return BigInt(value);
      if (/^0x[a-fA-F0-9]+$/.test(value)) return BigInt(value);
      const maybeHex32 = normalizeHex32(value);
      if (maybeHex32) return BigInt(maybeHex32);
    } catch {
      return null;
    }
  }
  return null;
}

function toTimestamp(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return Math.floor(value);
  }
  if (typeof value === 'string' && /^\d+$/.test(value)) {
    return parseInt(value, 10);
  }
  return null;
}

function getField(message: Record<string, unknown>, names: string[]): unknown {
  for (const name of names) {
    if (Object.prototype.hasOwnProperty.call(message, name)) {
      return message[name];
    }
  }
  return undefined;
}

function normalizeAddress(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return null;

  if (/^account-hash-[a-fA-F0-9]{64}$/.test(trimmed)) {
    return trimmed.toLowerCase();
  }

  if (/^0x[a-fA-F0-9]{40}$/.test(trimmed) || /^0x[a-fA-F0-9]{64}$/.test(trimmed)) {
    return trimmed.toLowerCase();
  }

  if (/^[a-fA-F0-9]{40}$/.test(trimmed) || /^[a-fA-F0-9]{64}$/.test(trimmed)) {
    return normalizeHex(trimmed);
  }

  return trimmed;
}

function parseSignature(signature: unknown): Uint8Array | null {
  if (signature instanceof Uint8Array) {
    return signature.length === 65 ? signature : null;
  }

  if (typeof signature === 'string') {
    const trimmed = signature.trim();

    const hex = trimmed.startsWith('0x') ? trimmed.slice(2) : trimmed;
    if (/^[a-fA-F0-9]{130}$/.test(hex)) {
      return Uint8Array.from(Buffer.from(hex, 'hex'));
    }

    try {
      const decoded = Buffer.from(trimmed, 'base64');
      if (decoded.length === 65) {
        return Uint8Array.from(decoded);
      }
    } catch {
      return null;
    }
  }

  if (Array.isArray(signature) && signature.every((b) => typeof b === 'number')) {
    if (signature.length !== 65) return null;
    return Uint8Array.from(signature as number[]);
  }

  return null;
}

function getTypedPayload(payload: Record<string, unknown>): Record<string, unknown> {
  return isRecord(payload.typedData) ? payload.typedData : payload;
}

function getCasperRpcUrl(network: 'casper' | 'casper-testnet'): string {
  if (network === 'casper-testnet') {
    return process.env.CASPER_TESTNET_RPC_URL || 'https://rpc.testnet.casperlabs.io/rpc';
  }
  return process.env.CASPER_RPC_URL || 'https://rpc.mainnet.casperlabs.io/rpc';
}

function getSettlementTimeoutMs(): number {
  const envValue = process.env.CASPER_SETTLEMENT_TIMEOUT_MS;
  if (!envValue) return 120_000;
  const parsed = Number(envValue);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 120_000;
}

function parseJsonLikeString(value: string): unknown {
  const trimmed = value.trim();
  if (!trimmed) return null;

  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    return JSON.parse(trimmed);
  }

  try {
    const decoded = Buffer.from(trimmed, 'base64').toString('utf-8');
    const normalized = decoded.trim();
    if (normalized.startsWith('{') || normalized.startsWith('[')) {
      return JSON.parse(normalized);
    }
  } catch {
    return null;
  }

  return null;
}

function toObjectCandidate(value: unknown): Record<string, unknown> | null {
  if (isRecord(value)) return value;
  if (typeof value === 'string') {
    try {
      const parsed = parseJsonLikeString(value);
      return isRecord(parsed) ? parsed : null;
    } catch {
      return null;
    }
  }
  return null;
}

function getNestedRecord(
  source: Record<string, unknown>,
  key: string
): Record<string, unknown> | null {
  const value = source[key];
  return isRecord(value) ? value : null;
}

function extractDeployFromSettlementPayload(payload: Record<string, unknown>): Deploy | null {
  const candidates: Array<unknown> = [
    payload.deploy,
    payload.signedDeploy,
    payload.signed_deploy,
    payload.casperDeploy,
    payload.deployJson,
    payload.deploy_json,
    getNestedRecord(payload, 'settlement')?.deploy,
    getNestedRecord(payload, 'casper')?.deploy,
  ];

  for (const candidate of candidates) {
    const deployJson = toObjectCandidate(candidate);
    if (!deployJson) continue;
    try {
      const deploy = Deploy.fromJSON(deployJson);
      deploy.validate();
      return deploy;
    } catch {
      // try next candidate
    }
  }

  return null;
}

function extractTransactionFromSettlementPayload(
  payload: Record<string, unknown>
): Transaction | null {
  const candidates: Array<unknown> = [
    payload.transaction,
    payload.casperTransaction,
    payload.transactionJson,
    payload.transaction_json,
    getNestedRecord(payload, 'settlement')?.transaction,
    getNestedRecord(payload, 'casper')?.transaction,
  ];

  for (const candidate of candidates) {
    const txJson = toObjectCandidate(candidate);
    if (!txJson) continue;
    try {
      const transaction = Transaction.fromJSON(txJson);
      transaction.validate();
      return transaction;
    } catch {
      // try next candidate
    }
  }

  return null;
}

function getDeployExecutionStatus(result: Awaited<ReturnType<RpcClient['waitForDeploy']>>): {
  status: 'processed' | 'failed';
  errorMessage?: string;
} {
  const v2Error = result.executionInfo?.executionResult?.errorMessage;
  if (typeof v2Error === 'string' && v2Error.trim()) {
    return { status: 'failed', errorMessage: v2Error };
  }
  if (result.executionInfo) {
    return { status: 'processed' };
  }

  const v1 = result.executionResultsV1?.[0]?.result;
  if (v1?.failure) {
    return {
      status: 'failed',
      errorMessage: v1.failure.errorMessage || 'Deploy execution failed',
    };
  }
  if (v1?.success) {
    return { status: 'processed' };
  }

  return {
    status: 'failed',
    errorMessage: 'Deploy confirmed but execution status was unavailable',
  };
}

function getTransactionExecutionStatus(
  result: Awaited<ReturnType<RpcClient['waitForTransaction']>>
): { status: 'processed' | 'failed'; errorMessage?: string } {
  const v2Error = result.executionInfo?.executionResult?.errorMessage;
  if (typeof v2Error === 'string' && v2Error.trim()) {
    return { status: 'failed', errorMessage: v2Error };
  }
  if (result.executionInfo) {
    return { status: 'processed' };
  }

  return {
    status: 'failed',
    errorMessage: 'Transaction confirmed but execution status was unavailable',
  };
}

export function parseCasperAuthorization(payload: unknown): CasperAuthorization | null {
  if (!isRecord(payload)) return null;

  const typedPayload = getTypedPayload(payload);
  const domain = typedPayload.domain;
  const types = typedPayload.types;
  const primaryType = typedPayload.primaryType;
  const message = typedPayload.message;

  if (
    !isRecord(domain) ||
    !isRecord(types) ||
    typeof primaryType !== 'string' ||
    !isRecord(message)
  ) {
    return null;
  }

  const signatureInput = payload.signature ?? typedPayload.signature;
  const signature = parseSignature(signatureInput);
  if (!signature) return null;

  const optionsSource = typedPayload.options;
  const options = isRecord(optionsSource) ? (optionsSource as TypedDataOptions) : undefined;

  const from = normalizeAddress(getField(message, ['from', 'owner', 'payer', 'signer']));
  const to = normalizeAddress(getField(message, ['to', 'payTo', 'recipient']));

  const amount = toBigInt(getField(message, ['value', 'amount']));
  const validAfter = toTimestamp(getField(message, ['validAfter', 'valid_after']));
  const validBefore = toTimestamp(getField(message, ['validBefore', 'valid_before', 'deadline']));
  const nonce = normalizeHex32(getField(message, ['nonce']));

  return {
    typedData: {
      domain: domain as EIP712Domain,
      types: types as TypeDefinitions,
      primaryType,
      message,
      options,
    },
    signature,
    settlementPayload: payload,
    rawSignature:
      typeof signatureInput === 'string' ? signatureInput : Buffer.from(signature).toString('hex'),
    from: from || undefined,
    to: to || undefined,
    value: amount?.toString(),
    validAfter: validAfter ?? undefined,
    validBefore: validBefore ?? undefined,
    nonce: nonce || undefined,
  };
}

export function verifyCasperAuthorization(
  authorization: CasperAuthorization,
  requirements: PaymentRequirements
): { valid: boolean; payer?: string; error?: string } {
  let recoveredSigner: string;
  try {
    const recoveredBytes = recoverTypedDataSigner(
      authorization.typedData.domain,
      authorization.typedData.types,
      authorization.typedData.primaryType,
      authorization.typedData.message,
      authorization.signature,
      authorization.typedData.options
    );
    recoveredSigner = `0x${Buffer.from(recoveredBytes).toString('hex')}`;
  } catch (error) {
    return {
      valid: false,
      error:
        error instanceof Error
          ? `Invalid Casper EIP-712 signature: ${error.message}`
          : 'Invalid Casper EIP-712 signature',
    };
  }

  const now = Math.floor(Date.now() / 1000);

  if (authorization.validAfter !== undefined && authorization.validAfter > now) {
    return { valid: false, error: 'Payment not yet valid' };
  }

  if (authorization.validBefore !== undefined && authorization.validBefore < now) {
    return { valid: false, error: 'Payment has expired' };
  }

  if (!authorization.value) {
    return {
      valid: false,
      error: 'Typed message does not expose amount/value field required for x402 validation',
    };
  }

  const paymentAmount = BigInt(authorization.value);
  const requiredAmount = BigInt(getRequiredAmount(requirements));
  if (paymentAmount < requiredAmount) {
    return {
      valid: false,
      error: `Payment amount ${paymentAmount} is less than required ${requiredAmount}`,
    };
  }

  if (requirements.payTo) {
    const expectedTo = normalizeAddress(requirements.payTo);
    if (!authorization.to) {
      return {
        valid: false,
        error: 'Typed message does not expose recipient field required for payTo validation',
      };
    }
    if (expectedTo && expectedTo !== authorization.to) {
      return {
        valid: false,
        error: 'Authorization recipient does not match payTo',
      };
    }
  }

  return {
    valid: true,
    payer: authorization.from || recoveredSigner,
  };
}

export async function executeCasperSettlement(
  params: CasperSettlementParams
): Promise<CasperSettlementResult> {
  const deploy = extractDeployFromSettlementPayload(params.authorization.settlementPayload);
  const transaction = deploy
    ? null
    : extractTransactionFromSettlementPayload(params.authorization.settlementPayload);

  if (!deploy && !transaction) {
    return {
      success: false,
      payer: params.authorization.from,
      executionStatus: 'failed',
      errorMessage:
        'Missing Casper settlement payload. Provide a signed deploy (`deploy`/`signedDeploy`) or signed `transaction` in paymentPayload.',
    };
  }

  const client = new RpcClient(new HttpHandler(getCasperRpcUrl(params.network)));
  const timeoutMs = getSettlementTimeoutMs();

  if (deploy) {
    try {
      const putResult = await client.putDeploy(deploy);
      const transactionHash = putResult.deployHash?.toHex?.() || deploy.hash?.toHex?.() || '';

      const execution = await client.waitForDeploy(deploy, timeoutMs);
      const status = getDeployExecutionStatus(execution);

      return {
        success: status.status === 'processed',
        executionStatus: status.status,
        transactionHash,
        payer: params.authorization.from,
        errorMessage: status.errorMessage,
      };
    } catch (error) {
      return {
        success: false,
        executionStatus: 'failed',
        transactionHash: deploy.hash?.toHex?.() || '',
        payer: params.authorization.from,
        errorMessage:
          error instanceof Error
            ? `Casper deploy settlement failed: ${error.message}`
            : 'Casper deploy settlement failed',
      };
    }
  }

  try {
    const putResult = await client.putTransaction(transaction!);
    const transactionHash =
      putResult.transactionHash?.toHex?.() || transaction!.hash?.toHex?.() || '';

    const execution = await client.waitForTransaction(transaction!, timeoutMs);
    const status = getTransactionExecutionStatus(execution);

    return {
      success: status.status === 'processed',
      executionStatus: status.status,
      transactionHash,
      payer: params.authorization.from,
      errorMessage: status.errorMessage,
    };
  } catch (error) {
    return {
      success: false,
      executionStatus: 'failed',
      transactionHash: transaction!.hash?.toHex?.() || '',
      payer: params.authorization.from,
      errorMessage:
        error instanceof Error
          ? `Casper transaction settlement failed: ${error.message}`
          : 'Casper transaction settlement failed',
    };
  }
}
