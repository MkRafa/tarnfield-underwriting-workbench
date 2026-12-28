const runtime = 'https://cdn.jsdelivr.net/npm/@huggingface/transformers@4.3.2';
const model = 'Xenova/flan-t5-small';
const definitions = [
  { field: 'insured', question: 'Who is the named insured?', labels: /named insured|applicant name/i },
  { field: 'industry', question: 'What is the business activity?', labels: /business activity|industry|nature of business/i },
  { field: 'state', question: 'What is the operating state?', labels: /operating state|primary location/i },
  { field: 'building', question: 'What is the building type?', labels: /building type|construction type/i },
  { field: 'tiv', question: 'What is the total insured value?', labels: /total insured value|total insurable value|\bTIV\b/i },
  { field: 'claims', question: 'What is the claims history?', labels: /claims history:|loss history|no losses reported/i },
];

let recognizer;
let lastPercentage;

function progress(message) {
  self.postMessage({ type: 'progress', message });
}

function modelSession() {
  if (!recognizer) {
    progress('Loading the browser model for the first run…');
    recognizer = import(runtime).then(({ env, pipeline }) => {
      env.allowLocalModels = false;
      env.useBrowserCache = true;
      env.backends.onnx.wasm.numThreads = 1;
      return pipeline('text2text-generation', model, {
        device: 'wasm', dtype: 'q8',
        progress_callback: status => {
          if (status.status !== 'progress' || !Number.isFinite(status.progress) || status.total < 1_000_000) return;
          const percentage = Math.floor(status.progress / 5) * 5;
          const file = status.file?.includes('encoder') ? 'encoder' : 'decoder and runtime';
          const message = 'Downloading model ' + file + ' · ' + percentage + '%';
          if (message === lastPercentage) return;
          lastPercentage = message;
          progress(message);
        },
      });
    });
    recognizer.catch(() => { recognizer = null; });
  }
  return recognizer;
}

async function text(infer, prompt, maxTokens, minimum = 0) {
  const output = await infer(prompt, { max_new_tokens: maxTokens, min_new_tokens: minimum, do_sample: false, num_beams: 1 });
  return (output[0]?.generated_text ?? '').trim().replace(/^["']|["']$/g, '');
}

async function facts(infer, sources) {
  const candidates = [];
  for (const { field, labels, question } of definitions) {
    const matched = sources.filter(source => labels.test(source.text)).slice(0, field === 'tiv' ? 4 : 2);
    for (const source of matched) {
      const lines = source.text.split('\n');
      const index = lines.findIndex(line => labels.test(line));
      const excerpt = index < 0 ? source.text : lines.slice(Math.max(0, index - 1), index + 3).join('\n');
      const value = await text(infer, 'Context: ' + excerpt.slice(0, 650) + '\nQuestion: ' + question + '\nGive only the answer from the context.', 24);
      if (value && value.length <= 180 && !/^(?:unknown|not provided|not specified|none)$/i.test(value)) {
        candidates.push({ field, value, sourceId: source.id });
      }
    }
  }
  return { facts: candidates };
}

self.onmessage = async ({ data }) => {
  try {
    const infer = await modelSession();
    if (data.stage === 'extract') {
      progress('Reading the source evidence on this device…');
      const result = await facts(infer, data.sources);
      self.postMessage({ type: 'result', result });
    } else {
      progress('Drafting the review summary on this device…');
      const summary = await text(infer, 'summarize: ' + data.narrative, 44, 5)
        || await text(infer, 'Write a short summary of this underwriting case: ' + data.narrative, 40, 4);
      const followUp = data.followUp
        ? await text(infer, 'Write a polite, one-sentence email to the broker. ' + data.followUp, 65) : '';
      self.postMessage({ type: 'result', result: { summary, followUp } });
    }
  } catch (error) {
    self.postMessage({ type: 'error', message: 'The browser model could not run. ' + String(error.message || error).slice(0, 155) });
  }
};
