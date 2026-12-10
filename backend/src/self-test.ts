// 门面：self-test 的实现已拆到 ./self-test/，此处只保留入口。
// npm test 仍执行 `tsx src/self-test.ts`；结构守卫要求同名目录的文件只能是门面。
import "./self-test/run.js";
