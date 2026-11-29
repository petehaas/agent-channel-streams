import { defineModel } from '@standardagents/spec';
import { openrouter } from '@standardagents/openrouter';

// The demo's reply model, through OpenRouter (OPENROUTER_API_KEY).
//
// `sort: 'latency'` asks OpenRouter to route each request to the host that is
// currently quickest for this model. On real calls MiniMax M3.1 Flash started
// replying 1.6-2.0 s after the caller stopped, against about 3.2 s for
// gpt-6-luna on OpenAI directly (voice_fast), and it followed the prompt,
// including the two-step change. See "The reply model" in the README.
export default defineModel({
  name: 'voice_openrouter',
  provider: openrouter,
  model: 'minimax/minimax-m3.1-flash',
  providerOptions: {
    provider: { sort: 'latency' },
  },
});
