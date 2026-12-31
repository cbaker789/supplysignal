let running = false;
export async function generateLocal(messages, format) {
  if (running) throw new Error('Model busy');
  running = true;
  try {
    const response = await fetch('http://127.0.0.1:11434/api/chat', {
      method:'POST', headers:{'content-type':'application/json'}, redirect:'error',
      body:JSON.stringify({model:process.env.ASSISTANT_MODEL || 'qwen3:8b', messages, format,
        stream:false, think:false, options:{temperature:0, num_predict:format ? 100 : 550, num_ctx:8192}}),
      signal:AbortSignal.timeout(60000)
    });
    if (!response.ok) throw new Error('Local model unavailable');
    const content = (await response.json()).message?.content?.trim();
    if (!content) throw new Error('Empty response');
    return content;
  } finally { running = false; }
}
