// prospect-execution-mysql-test 的前置准备：从 r100 的 main() 头部逐字搬来，包成 createSeeds()。
import { randomUUID } from "node:crypto";
import mysql from "mysql2/promise";
import { connectionOptions } from "./harness.js";

export async function createSeeds() {
const adminConnectionUrl = process.env.MYSQL_TEST_ADMIN_URL;

const applicationUrl = process.env.MYSQL_TEST_APP_URL
    || adminConnectionUrl;

if (!applicationUrl || !adminConnectionUrl) {
    throw new Error(
      "Prospect execution MySQL test requires MYSQL_TEST_ADMIN_URL"
    );
  }

const adminUrl = new URL(adminConnectionUrl);

const appUrl = new URL(applicationUrl);

const databaseName =
    `goodjob_execution_test_${
      randomUUID().replaceAll("-", "").slice(0, 16)
    }`;

const admin = await mysql.createConnection(connectionOptions(adminUrl));

const timelineStart = Date.now() + 10 * 60_000;

let timelineTick = 0;

const tick = () => new Date(
    timelineStart + timelineTick++ * 1_000
  ).toISOString();

  return { adminConnectionUrl, applicationUrl, adminUrl, appUrl, databaseName, admin, timelineStart, timelineTick, tick };
}
