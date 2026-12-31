import { lazyStream, type Api, type ApiStreamOptions, type Model, type SimpleStreamOptions, type TranscriptContext } from "@earendil-works/pi-ai";
import type { Provider } from "@earendil-works/pi-ai/models";
import { builtinProviders } from "@earendil-works/pi-ai/providers/all";
import { getAgentDir, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const endpoint = "https://api.openai.com/v1";
const accountLabels = ["Main", "Shared", "Favor", "Database"];
const defaultLabel = (slot: number) => accountLabels[slot - 1] ?? `Account ${slot}`;
const validLabel = (value: string) => value.length >= 1 && value.length <= 40 && !/[\p{Cc}\p{Cf}]/u.test(value);

function readLabel(path: string, slot: number) {
  try {
    const label = readFileSync(path, "utf8").trim();
    return validLabel(label) ? label : defaultLabel(slot);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    return defaultLabel(slot);
  }
}

function wireContext(context: TranscriptContext, id: string): TranscriptContext {
  return {
    ...context,
    messages: context.messages.map((message) => {
      if (message.role !== "assistant") return message;
      if (message.provider === id) return { ...message, provider: "openai" };
      // Do not replay native OpenAI's account-bound reasoning as same-provider history.
      if (message.provider === "openai") return { ...message, provider: "openai-account-foreign" };
      return message;
    }),
  };
}

function wireOptions<T extends SimpleStreamOptions>(model: Model<Api>, options?: T): T | undefined {
  if (!options) return undefined;
  return {
    ...options,
    onPayload: options.onPayload && ((payload: unknown) => options.onPayload!(payload, model)),
    onResponse: options.onResponse && ((response: Parameters<NonNullable<T["onResponse"]>>[0]) => options.onResponse!(response, model)),
    onProviderStreamEvent: options.onProviderStreamEvent && ((event: unknown) => options.onProviderStreamEvent!(event, model)),
  };
}

function account(native: Provider, id: string, label: string): Provider {
  const models = native.getModels().map((model) => ({
    ...model, provider: id, label: model.label ? `${label} · ${model.label}` : label,
  }));
  function forward(model: Model<Api>, options: SimpleStreamOptions | undefined, start: () => ReturnType<Provider["streamSimple"]>) {
    return lazyStream(model, async () => {
      if (model.baseUrl !== endpoint) throw new Error(`${id} requires the native OpenAI endpoint`);
      // Native Responses uses the literal `openai` ID to enable subscription-safe payloads.
      // Auth was already resolved by Pi using the alias. Restore the alias on every public event.
      return (async function* () {
        for await (const event of start()) {
          if (event.type === "done") yield { ...event, message: { ...event.message, provider: id } };
          else if (event.type === "error") yield { ...event, error: { ...event.error, provider: id } };
          else yield { ...event, partial: { ...event.partial, provider: id } };
        }
      })();
    }, undefined, options?.signal);
  }
  return {
    id,
    name: `OpenAI ${label}`,
    baseUrl: native.baseUrl,
    auth: { oauth: native.auth.oauth }, // Never inherit the ambient OPENAI_API_KEY fallback.
    chatApis: native.chatApis,
    getModels: () => models,
    stream<T extends Api>(model: Model<T>, context: TranscriptContext, options?: ApiStreamOptions<T>) {
      return forward(model, options, () => native.stream({ ...model, provider: "openai" }, wireContext(context, id), wireOptions(model, options)));
    },
    streamSimple(model, context, options) {
      return forward(model, options, () => native.streamSimple({ ...model, provider: "openai" }, wireContext(context, id), wireOptions(model, options)));
    },
  };
}

export default function register(pi: ExtensionAPI) {
  const raw = process.env.PI_OPENAI_ACCOUNT_COUNT ?? "4";
  if (!/^(?:[1-9]|[12][0-9]|3[0-2])$/.test(raw)) {
    throw new Error("PI_OPENAI_ACCOUNT_COUNT must be an integer from 1 to 32");
  }
  const native = builtinProviders().find((provider) => provider.id === "openai");
  if (!native?.auth.oauth?.isSubscription || native.baseUrl !== endpoint || native.refreshModels ||
      native.fetchDeferred || native.cancelDeferred || !native.getModels().length ||
      native.getModels().some((model) => model.api !== "openai-responses" || model.baseUrl !== endpoint)) {
    throw new Error("Unsupported Pi native OpenAI provider; see pi-openai-accounts compatibility documentation");
  }
  const directory = join(getAgentDir(), "openai-account-names");
  const slots = new Map<string, number>(Array.from({ length: Number(raw) }, (_, i) => [`openai-account-${i + 1}`, i + 1] as const));
  const labelPath = (slot: number) => join(directory, `${slot}.txt`);
  for (const [id, slot] of slots) {
    pi.registerProvider(account(native, id, readLabel(labelPath(slot), slot)));
  }

  pi.registerCommand("openai-account-name", {
    description: "Rename a signed-in OpenAI slot: /openai-account-name <number> <name|--reset>",
    handler: async (args, ctx) => {
      const match = /^(?:openai-account-)?([1-9]\d*)\s+(.+)$/u.exec(args.trim());
      const id = `openai-account-${match?.[1]}`;
      const slot = slots.get(id);
      const label = match?.[2].trim() ?? "";
      if (slot === undefined || !validLabel(label)) {
        ctx.ui.notify("Usage: /openai-account-name <slot> <name (1–40 characters) or --reset>", "warning");
        return;
      }
      const model = ctx.modelRegistry.getProvider(id)?.getModels()[0];
      if (!model || !ctx.modelRegistry.isUsingOAuth(model)) {
        ctx.ui.notify(`Sign in first: /login ${id}`, "warning");
        return;
      }
      const path = labelPath(slot);
      if (label === "--reset") rmSync(path, { force: true });
      else {
        mkdirSync(directory, { recursive: true });
        const temporary = `${path}.${randomUUID()}.tmp`;
        try {
          writeFileSync(temporary, `${label}\n`, { mode: 0o600, flag: "wx" });
          renameSync(temporary, path);
        } finally {
          rmSync(temporary, { force: true });
        }
      }
      const updated = label === "--reset" ? defaultLabel(slot) : label;
      pi.registerProvider(account(native, id, updated));
      ctx.ui.notify(`Renamed ${id} to OpenAI ${updated}`, "info");
    },
  });
}
