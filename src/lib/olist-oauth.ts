import {
  createCipheriv,
  createDecipheriv,
  createHmac,
  createHash,
  randomBytes,
} from "node:crypto";
import { z } from "zod";
import { carrierRequest } from "../../integrations/carriers/http";
import { CarrierError } from "../../integrations/carriers/types";

const issuer =
  "https://accounts.tiny.com.br/realms/tiny/protocol/openid-connect";
const enviosIssuer =
  "https://accounts.olist.com/realms/integration/protocol/openid-connect";
export const olistEnviosCallback = "/api/admin/olist/envios/callback";
export const olistEnviosStateCookie = "__Host-olist-envios-state";
export const olistCallback = "/api/admin/olist/callback";
export const olistOrdersPage = "/admin/pedidos/olist";
export const olistStateCookie = "__Host-olist-state";

export function olistConfiguration(envios = false) {
  const clientId = (
    envios ? process.env.OLIST_ENVIOS_CLIENT_ID : process.env.OLIST_CLIENT_ID
  )?.trim();
  const clientSecret = (
    envios
      ? process.env.OLIST_ENVIOS_CLIENT_SECRET
      : process.env.OLIST_CLIENT_SECRET
  )?.trim();
  const serverUrl = process.env.APP_URL;
  if (!clientId || !clientSecret || !serverUrl)
    throw new CarrierError("OLIST_OAUTH_CONFIG_MISSING", false);
  const origin = new URL(serverUrl);
  if (origin.protocol !== "https:" || origin.username || origin.password)
    throw new CarrierError("OLIST_OAUTH_CONFIG_MISSING", false);
  return {
    clientId,
    clientSecret,
    redirectUri: new URL(envios ? olistEnviosCallback : olistCallback, origin)
      .href,
  };
}

export function olistAuthorizationUrl(state: string, verifier?: string) {
  const { clientId, redirectUri } = olistConfiguration(!!verifier);
  const url = new URL((verifier ? enviosIssuer : issuer) + "/auth");
  url.search = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    response_type: "code",
    scope: "openid",
    state,
    ...(verifier
      ? {
          kc_idp_hint: "tiny",
          code_challenge: createHash("sha256")
            .update(verifier)
            .digest("base64url"),
          code_challenge_method: "S256",
        }
      : {}),
  }).toString();
  return url;
}

const responseSchema = z.object({
  access_token: z.string().min(1),
  refresh_token: z.string().min(1).optional(),
  expires_in: z.number().int().positive(),
});

export async function exchangeOlistToken(
  input: { code: string; verifier?: string } | { refreshToken: string },
  fetcher = fetch,
  envios = false,
) {
  const { clientId, clientSecret, redirectUri } = olistConfiguration(envios);
  const grant =
    "code" in input
      ? {
          grant_type: "authorization_code",
          code: input.code,
          redirect_uri: redirectUri,
        }
      : { grant_type: "refresh_token", refresh_token: input.refreshToken };
  const body = new URLSearchParams({
    client_id: clientId,
    client_secret: clientSecret,
  });
  for (const [name, value] of Object.entries(grant)) body.set(name, value);
  if (envios && "code" in input) {
    if (!input.verifier)
      throw new CarrierError("OLIST_ENVIOS_PKCE_MISSING", false);
    body.set("code_verifier", input.verifier);
  }
  const response = await carrierRequest(
    (envios ? enviosIssuer : issuer) + "/token",
    {
      method: "POST",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body,
    },
    fetcher,
  );
  const parsed = responseSchema.safeParse(response);
  if (!parsed.success) throw new CarrierError("INVALID_OLIST_RESPONSE", false);
  return parsed.data;
}

const tokenSchema = z.object({
  accessToken: z.string(),
  refreshToken: z.string().optional(),
});
type Tokens = z.infer<typeof tokenSchema>;

function encryptionKey() {
  const secret = process.env.DOCUMENT_HMAC_KEY;
  if (!secret || secret.length < 32)
    throw new CarrierError("OLIST_OAUTH_CONFIG_MISSING", false);
  return createHmac("sha256", secret)
    .update("olist-oauth-token-encryption-v1")
    .digest();
}

export function sealOlistTokens(tokens: Tokens) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", encryptionKey(), iv);
  const data = Buffer.concat([
    cipher.update(JSON.stringify(tokens)),
    cipher.final(),
  ]);
  return Buffer.concat([iv, cipher.getAuthTag(), data]).toString("base64url");
}

export function openOlistTokens(sealed: string): Tokens {
  const bytes = Buffer.from(sealed, "base64url");
  const decipher = createDecipheriv(
    "aes-256-gcm",
    encryptionKey(),
    bytes.subarray(0, 12),
  );
  decipher.setAuthTag(bytes.subarray(12, 28));
  const data = Buffer.concat([
    decipher.update(bytes.subarray(28)),
    decipher.final(),
  ]);
  return tokenSchema.parse(JSON.parse(data.toString("utf8")));
}
