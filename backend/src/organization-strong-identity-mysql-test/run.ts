// organization-strong-identity-mysql-test 的 runner：try/catch/finally 骨架保持在原处，大块断言按原顺序交给 part-0N。
import { sqlString } from "./harness.js";
import { databaseCreated, grantedAccount, exitCode, stage, setDatabaseCreated, setGrantedAccount, setExitCode, setStage } from "./harness.js";
import { createSeeds } from "./seeds.js";
import { runPart1 } from "./part-01.js";
import { runPart2 } from "./part-02.js";
import { runPart3 } from "./part-03.js";

async function main() {
  const seed = await createSeeds();
  const { databaseName, admin } = seed;
  try {
  const shared1 = await runPart1(seed);
  const shared2 = await runPart2({ ...seed, ...shared1 });
  const shared3 = await runPart3({ ...shared1, ...shared2 });
  } catch (error) {
    console.error(`Organization Identity MySQL test failed at: ${stage}`);
    console.error(error);
  } finally {
    if (databaseCreated) {
      if (grantedAccount) {
        const separator = grantedAccount.lastIndexOf("@");
        const accountUser = grantedAccount.slice(0, separator);
        const accountHost = grantedAccount.slice(separator + 1);
        await admin.query(
          `REVOKE ALL PRIVILEGES ON \`${databaseName}\`.* FROM ${
            sqlString(accountUser)
          }@${sqlString(accountHost)}`
        ).catch(() => undefined);
      }
      await admin.query(`DROP DATABASE IF EXISTS \`${databaseName}\``);
    }
    await admin.end();
    process.exit(exitCode);
  }
}

await main();
