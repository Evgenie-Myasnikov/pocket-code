import path from 'node:path';
import {allowedPath,HttpError,within} from './security.js';
import {projectArtifact} from './project-artifact.js';
import {mediaChunk} from './media-transfer.js';
/** Paired-PC clients only. Internal upload state directories are never previewable. */
export async function messageAttachment(project:string,uploads:string,input:string,mediaOffset?:number){
  const file=path.resolve(project,input);
  const preview=async(root:string)=>mediaOffset===undefined?projectArtifact(root,file):mediaChunk(await allowedPath([root],file),mediaOffset);
  if(within(project,file))return preview(project);
  const relative=path.relative(uploads,file),parts=relative.split(path.sep);
  if(parts.length!==2||! /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(parts[0])||parts[1].startsWith('.'))throw new HttpError(403,'Attachment is outside permitted folders');
  await allowedPath([uploads],file);
  return preview(path.join(uploads,parts[0]));
}
