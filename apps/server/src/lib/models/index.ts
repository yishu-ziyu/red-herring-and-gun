import { anthropic } from "./anthropic.js";
import { deepseek } from "./deepseek.js";
import { minimax } from "./minimax.js";
import { stepfun } from "./stepfun.js";
import type { ModelProvider } from "./provider.js";

/** Default order: MiniMax-M4 main, DeepSeek-Flash (1214) heterogeneous fallback, then StepFun & Claude. */
export const MODEL_PROVIDERS: ModelProvider[] = [minimax, deepseek, stepfun, anthropic];

export * from "./provider.js";
