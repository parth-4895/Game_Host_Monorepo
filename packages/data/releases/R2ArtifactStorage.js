import { S3Client, PutObjectCommand, GetObjectCommand, DeleteObjectCommand } from "@aws-sdk/client-s3";
import { safeKey, verifyBytes, MAX_OBJECT_BYTES } from "./artifactKeys.js";

export class R2ArtifactStorage {
  constructor({ accountId, accessKeyId, secretAccessKey, publicBucket, privateBucket, publicBaseUrl, client }) {
    if (!publicBucket || !privateBucket || publicBucket === privateBucket || !publicBaseUrl?.startsWith("https://")) throw new Error("Distinct public/private R2 buckets and HTTPS client origin required");
    const publicOrigin=new URL(publicBaseUrl.replace('{gameId}','game'));
    if(!publicBaseUrl.includes('{gameId}') || publicOrigin.username || publicOrigin.password || publicOrigin.search || publicOrigin.hash || publicOrigin.pathname!=='/')
      throw new Error('Use a game-specific public HTTPS origin without credentials, paths or query strings');
    if(!client && (!/^[a-f0-9]{32}$/i.test(accountId??'') || !accessKeyId || !secretAccessKey))throw new Error('Valid R2 account credentials required');
    this.buckets = { public: publicBucket, private: privateBucket };
    this.publicBaseUrl = publicBaseUrl.replace(/\/$/, "");
    this.client = client ?? new S3Client({ region: "auto", endpoint: `https://${accountId}.r2.cloudflarestorage.com`,
      credentials: { accessKeyId, secretAccessKey }, requestChecksumCalculation: "WHEN_REQUIRED", responseChecksumValidation: "WHEN_REQUIRED" });
  }
  publicUrl(key) { return `${this.publicBaseUrl.replace('{gameId}',safeKey(key).split('/')[0])}/${safeKey(key).split("/").map(encodeURIComponent).join("/")}`; }
  #location(visibility, key) {
    if (!this.buckets[visibility]) throw new Error("Unknown artifact visibility");
    return { Bucket: this.buckets[visibility], Key: safeKey(key) };
  }
  async put({ visibility, key, body, sha256, contentType }) {
    verifyBytes(body, sha256);
    try {
      await this.client.send(new PutObjectCommand({ ...this.#location(visibility, key), Body: body,
        ContentType: contentType, StorageClass: "STANDARD", IfNoneMatch: "*", Metadata: { sha256 },
        CacheControl: visibility === "public" ? "public,max-age=31536000,immutable" : "private,no-store" }));
    } catch (err) {
      if (err.$metadata?.httpStatusCode !== 412) throw err;
      verifyBytes(await this.get({ visibility, key }), sha256);
    }
  }
  async get({ visibility, key }) {
    const response = await this.client.send(new GetObjectCommand(this.#location(visibility, key)));
    if (response.ContentLength > MAX_OBJECT_BYTES) throw new Error("Artifact object too large");
    const chunks = []; let size = 0;
    for await (const chunk of response.Body) {
      size += chunk.length;
      if (size > MAX_OBJECT_BYTES) { response.Body.destroy?.(); throw new Error("Artifact object too large"); }
      chunks.push(Buffer.from(chunk));
    }
    return Buffer.concat(chunks);
  }
  async delete({ visibility, key }) { await this.client.send(new DeleteObjectCommand(this.#location(visibility, key))); }
}
