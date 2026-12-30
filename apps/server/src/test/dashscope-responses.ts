export const chatResponse = (tokens = 1001): Response =>
  Response.json({
    choices: [{ finish_reason: 'stop', message: { content: '关键步骤' } }],
    usage: { total_tokens: tokens },
  });

export const uploadPolicy = {
  upload_host: 'https://tmp.oss-cn-beijing.aliyuncs.com',
  upload_dir: 'temp',
  oss_access_key_id: 'test',
  signature: 'test',
  policy: 'test',
};

export function transcriptionResponses(): Response[] {
  return [
    Response.json({ data: uploadPolicy }),
    new Response(),
    Response.json({ output: { task_id: 'task' } }),
    Response.json({
      output: {
        task_status: 'SUCCEEDED',
        results: [{ transcription_url: uploadPolicy.upload_host + '/result' }],
      },
    }),
    Response.json({
      transcripts: [{ sentences: [{ begin_time: 250, end_time: 4000, text: '你好' }] }],
    }),
  ];
}
