import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { exportJWK, generateKeyPair, SignJWT, type CryptoKey } from "jose";

/** A stand-in realm: discovery, signing keys, and tokens signed with them. */
export class FakeRealm {
  private constructor(
    readonly issuer: string,
    private readonly server: Server,
    private readonly key: CryptoKey,
  ) {}

  static async start(): Promise<FakeRealm> {
    const { publicKey, privateKey } = await generateKeyPair("RS256");
    const jwk = { ...(await exportJWK(publicKey)), kid: "test", alg: "RS256", use: "sig" };
    const server = createServer((req, res) => {
      res.setHeader("content-type", "application/json");
      if (req.url === "/realms/test/.well-known/openid-configuration") {
        res.end(JSON.stringify({ issuer, jwks_uri: `${issuer}/certs` }));
      } else if (req.url === "/realms/test/certs") {
        res.end(JSON.stringify({ keys: [jwk] }));
      } else {
        res.statusCode = 404;
        res.end("{}");
      }
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const issuer = `http://127.0.0.1:${(server.address() as AddressInfo).port}/realms/test`;
    return new FakeRealm(issuer, server, privateKey);
  }

  token(
    options: { roles?: string[]; issuer?: string; expiresIn?: number | null; key?: CryptoKey } = {},
  ): Promise<string> {
    const { roles = ["userman-provisioner"], issuer = this.issuer, expiresIn = 300, key = this.key } = options;
    const now = Math.floor(Date.now() / 1000);
    const jwt = new SignJWT({ realm_access: { roles } })
      .setProtectedHeader({ alg: "RS256", kid: "test" })
      .setIssuer(issuer)
      .setIssuedAt(now);
    if (expiresIn !== null) jwt.setExpirationTime(now + expiresIn);
    return jwt.sign(key);
  }

  stop(): Promise<void> {
    return new Promise((resolve) => this.server.close(() => resolve()));
  }
}
