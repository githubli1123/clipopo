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

const fileResult = {
  transcription_url: uploadPolicy.upload_host + '/result',
  subtask_status: 'SUCCEEDED',
};

export const failedTranscriptions = [
  {
    name: 'a task with no speech and no result URL',
    output: { task_status: 'FAILED', code: 'SUCCESS_WITH_NO_VALID_FRAGMENT' },
    reason: '没有识别到有效语音。',
  },
  {
    name: 'a result URL without a file status',
    output: {
      task_status: 'SUCCEEDED',
      results: [{ transcription_url: fileResult.transcription_url }],
    },
    reason: '供应商未能完成语音转写。',
  },
  {
    name: 'no speech in the submitted file',
    output: {
      task_status: 'FAILED',
      results: [{ subtask_status: 'FAILED', message: 'ASR: SUCCESS_WITH_NO_VALID_FRAGMENT' }],
    },
    reason: '没有识别到有效语音。',
  },
  {
    name: 'a file download failure within a completed task',
    output: {
      task_status: 'SUCCEEDED',
      results: [{ subtask_status: 'FAILED', code: 'InvalidFile.DownloadFailed' }],
    },
    reason: '转写服务无法下载音频文件。',
  },
  {
    name: 'a file error code despite successful status fields',
    output: {
      task_status: 'SUCCEEDED',
      results: [{ ...fileResult, code: 'InvalidFile.DownloadFailed' }],
    },
    reason: '转写服务无法下载音频文件。',
  },
  {
    name: 'a failed file with a result URL and a private diagnostic',
    output: {
      task_status: 'SUCCEEDED',
      results: [
        { ...fileResult, subtask_status: 'FAILED', message: 'do not show provider details' },
      ],
    },
    reason: '供应商未能完成语音转写。',
  },
  {
    name: 'multiple file results for one audio upload',
    output: { task_status: 'SUCCEEDED', results: [fileResult, fileResult] },
    reason: '供应商未能完成语音转写。',
  },
];

export function transcriptionResponses(
  output: object = { task_status: 'SUCCEEDED', results: [fileResult] },
): Response[] {
  return [
    Response.json({ data: uploadPolicy }),
    new Response(),
    Response.json({ output: { task_id: 'task' } }),
    Response.json({ output }),
    Response.json({
      transcripts: [{ sentences: [{ begin_time: 250, end_time: 4000, text: '你好' }] }],
    }),
  ];
}
