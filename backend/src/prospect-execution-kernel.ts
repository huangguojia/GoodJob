// 门面：kernel 的实现已拆到 ./prospect-execution-kernel/，此处只做转出。
export { ProspectExecutionKernel } from "./prospect-execution-kernel/kernel.js";
export { ProspectExecutionKernelError } from "./prospect-execution-kernel/types.js";
export type {
  ProspectExecutionClaim,
  ProspectExecutionKernelOptions,
  ProspectExecutionProviderDispatcher,
  ProspectPreparedProviderRequest
} from "./prospect-execution-kernel/types.js";
