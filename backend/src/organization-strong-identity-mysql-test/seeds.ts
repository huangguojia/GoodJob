// organization-strong-identity-mysql-test 的前置准备：从 r100 的 main() 头部逐字搬来，包成 createSeeds()。
import {
  createCipheriv,
  createHmac,
  hkdfSync,
  randomBytes,
  randomUUID
} from "node:crypto";
import mysql from "mysql2/promise";
import { connectionOptions } from "./harness.js";

export async function createSeeds() {
const adminConnectionUrl = process.env.MYSQL_TEST_ADMIN_URL;

const applicationUrl = process.env.MYSQL_TEST_APP_URL
    || adminConnectionUrl;

if (!applicationUrl || !adminConnectionUrl) {
    throw new Error(
      "Organization Identity MySQL test requires MYSQL_TEST_ADMIN_URL"
    );
  }

const adminUrl = new URL(adminConnectionUrl);

const appUrl = new URL(applicationUrl);

const databaseName =
    `goodjob_identity_test_${randomUUID().replaceAll("-", "").slice(0, 16)}`;

const admin = await mysql.createConnection(connectionOptions(adminUrl));

  return { adminConnectionUrl, applicationUrl, adminUrl, appUrl, databaseName, admin };
}
