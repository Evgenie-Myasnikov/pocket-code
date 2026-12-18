import {mediaType, videoApp, videoInstruction} from './chat-media.js';
import {codexModels} from './codex-models.js';
import type {CodexRpc} from './codex-rpc.js';
import {allowedPath, HttpError} from './security.js';

type Input = {text:string; attachmentPaths?:string[]; reasoningEffort?:string; serviceTier?:string};
type Part = {type:'text';text:string} | {type:'localImage'|'localAudio';path:string} | typeof videoApp;

/** Video is an app tool in Codex, separate from the model's direct input modalities. */
async function requireVideoTools(rpc:CodexRpc, threadId:string) {
  const result = await rpc.request('mcpServerStatus/list', {
    threadId, serverName:'codex_apps', connectorId:'connector_openai_video_tool', limit:100
  }).catch(() => null);
  const tools = result?.data?.find((entry:any) => entry?.name === 'codex_apps')?.tools;
  if (!tools?.['video_understanding.get_metadata'] || !tools?.['video_understanding.video_view'])
    throw new HttpError(400, 'Video Understanding is unavailable in Codex. Check the app, account and workspace permissions on the PC.');
}

/** Both turn/start and turn/steer use the actual thread model and the same checked local files. */
export async function codexInput(rpc:CodexRpc, threadId:string, modelId:string|undefined, roots:string[], input:Input) {
  const files = await Promise.all((input.attachmentPaths || []).map(file => allowedPath(roots,file)));
  const video = files.some(file => mediaType(file)?.startsWith('video/'));
  const audio = files.some(file => mediaType(file)?.startsWith('audio/'));
  if (input.reasoningEffort || input.serviceTier || video || audio) {
    const catalog = codexModels((await rpc.request('model/list', {includeHidden:false,limit:100})).data, 'validation');
    const model = catalog.find(candidate => candidate.id === modelId);
    if (input.reasoningEffort && !model?.reasoningEfforts.includes(input.reasoningEffort))
      throw new HttpError(400, 'This reasoning effort is unavailable for the selected Codex model. Refresh the models and choose another effort.');
    if (input.serviceTier && !model?.serviceTiers?.some(tier => tier.id === input.serviceTier))
      throw new HttpError(400, 'This speed is unavailable for the selected Codex model. Refresh the models and choose another speed.');
    if (audio && !model?.inputModalities?.includes('audio'))
      throw new HttpError(400, 'Choose a Codex model with audio input to analyze this recording.');
    if (video) {
      if (!model?.inputModalities?.includes('image'))
        throw new HttpError(400, 'Choose a Codex model with vision to analyze this video.');
      await requireVideoTools(rpc, threadId);
    }
  }
  const parts:Part[] = [{type:'text',text:video ? videoInstruction + '\n\n' + input.text : input.text}];
  if (video) parts.push(videoApp);
  for (const file of files) {
    if (/\.(png|jpe?g|gif|webp)$/i.test(file)) parts.push({type:'localImage',path:file});
    else if (mediaType(file)?.startsWith('audio/')) parts.push({type:'localAudio',path:file});
    // Chat and chain prompts already end with a machine-readable list of paths.
    else if (!input.text.includes(JSON.stringify(file))) parts.push({type:'text',text:`Attached file on this PC: ${file}`});
  }
  return parts;
}
