import { CarrierError } from "../../integrations/carriers/types";
import { db } from "./db";
import {
  exchangeOlistToken,
  openOlistTokens,
  sealOlistTokens,
} from "./olist-oauth";

const defaultConnectionId = "default";
const enviosConnectionId = "envios";
type TokenResponse = Awaited<ReturnType<typeof exchangeOlistToken>>;

function storedConnection(
  result: TokenResponse,
  previousRefreshToken?: string,
) {
  return {
    tokens: sealOlistTokens({
      accessToken: result.access_token,
      refreshToken: result.refresh_token ?? previousRefreshToken,
    }),
    expiresAt: new Date(Date.now() + result.expires_in * 1000),
  };
}

export async function connectOlist(code: string, verifier?: string) {
  const connectionId = verifier ? enviosConnectionId : defaultConnectionId;
  const result = await exchangeOlistToken(
    { code, verifier },
    fetch,
    !!verifier,
  );
  const data = storedConnection(result);
  if (!verifier) {
    await db.olistConnection.upsert({
      where: { id: connectionId },
      create: { id: connectionId, ...data },
      update: data,
    });
    return;
  }
  await db.$transaction([
    db.olistConnection.upsert({
      where: { id: connectionId },
      create: { id: connectionId, ...data },
      update: data,
    }),
    db.carrier.upsert({
      where: { code: "OLIST" },
      create: { code: "OLIST", name: "Olist", enabled: true },
      update: { enabled: true },
    }),
  ]);
}

export async function olistAccessToken(envios = false) {
  const connectionId = envios ? enviosConnectionId : defaultConnectionId;
  const refreshBefore = envios ? 30 * 60_000 : 30_000;
  const connection = await db.olistConnection.findUnique({
    where: { id: connectionId },
  });
  if (!connection)
    return envios ? undefined : process.env.OLIST_API_TOKEN?.trim();
  const tokens = openOlistTokens(connection.tokens);
  if (connection.expiresAt.getTime() > Date.now() + refreshBefore)
    return tokens.accessToken;

  return db.$transaction(
    async (tx) => {
      // A refresh token can rotate. Serialize refreshes even across Vercel instances.
      const [current] = await tx.$queryRaw<
        { tokens: string; expiresAt: Date }[]
      >`SELECT "tokens", "expiresAt" FROM "OlistConnection" WHERE "id" = ${connectionId} FOR UPDATE`;
      if (!current) throw new CarrierError("OLIST_RECONNECT", false);
      const latest = openOlistTokens(current.tokens);
      if (current.expiresAt.getTime() > Date.now() + refreshBefore)
        return latest.accessToken;
      if (!latest.refreshToken)
        throw new CarrierError("OLIST_RECONNECT", false);
      try {
        const result = await exchangeOlistToken(
          { refreshToken: latest.refreshToken },
          fetch,
          envios,
        );
        await tx.olistConnection.update({
          where: { id: connectionId },
          data: storedConnection(result, latest.refreshToken),
        });
        return result.access_token;
      } catch (error) {
        if (error instanceof CarrierError && !error.retryable)
          throw new CarrierError("OLIST_RECONNECT", false);
        throw error;
      }
    },
    { timeout: 20_000 },
  );
}
