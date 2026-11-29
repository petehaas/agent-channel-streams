import { defineModel } from '@standardagents/spec';
import { openai } from '@standardagents/openai';

// The reply model on OpenAI directly. The demo uses voice_openrouter instead,
// which was faster on real calls; set the order_support prompt's model to
// 'voice_fast' to use this one. The voice side does not depend on this choice.
export default defineModel({
  name: 'voice_fast',
  provider: openai,
  model: 'gpt-6-luna',
});
