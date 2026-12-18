import {test,expect,type Page} from '@playwright/test';
import {chatMenu,newChat} from './chat-navigation';
import {desktop} from './desktop-fixture';

async function syntheticVideo(page:Page){
  return Buffer.from(await page.evaluate(async()=>{
    const canvas=document.createElement('canvas');document.body.append(canvas);
    canvas.width=320;canvas.height=180;
    const ctx=canvas.getContext('2d')!;
    const stream=canvas.captureStream(0),recorder=new MediaRecorder(stream,{mimeType:'video/webm;codecs=vp8'});
    const chunks:Blob[]=[];
    recorder.ondataavailable=e=>chunks.push(e.data);
    const finished=new Promise<void>(resolve=>{recorder.onstop=()=>resolve();});
    recorder.start();
    for(let i=0;i<16;i++){
      ctx.fillStyle='#112733';ctx.fillRect(0,0,320,180);
      ctx.fillStyle='#44debb';ctx.fillRect(30+i*14,72,36,36);
      (stream.getVideoTracks()[0] as CanvasCaptureMediaStreamTrack).requestFrame();
      await new Promise(resolve=>setTimeout(resolve,90));
    }
    recorder.stop();await finished;stream.getTracks().forEach(track=>track.stop());
    return Array.from(new Uint8Array(await new Blob(chunks).arrayBuffer()));
  }));
}

function silentWav(){
  const bytes=Buffer.alloc(32044);
  bytes.write('RIFF');bytes.writeUInt32LE(bytes.length-8,4);bytes.write('WAVEfmt ',8);
  bytes.writeUInt32LE(16,16);bytes.writeUInt16LE(1,20);bytes.writeUInt16LE(1,22);
  bytes.writeUInt32LE(16000,24);bytes.writeUInt32LE(32000,28);bytes.writeUInt16LE(2,32);
  bytes.writeUInt16LE(16,34);bytes.write('data',36);bytes.writeUInt32LE(bytes.length-44,40);
  return bytes;
}

test('Codex records a single speed choice, plays a draft and opens both user and generated video',async({page})=>{
  const root='C:\\Demo\\Player',video=await syntheticVideo(page),sent:any[]=[],reads:string[]=[];
  expect(video.length).toBeGreaterThan(500);
  await page.setViewportSize({width:390,height:844});
  await page.addInitScript(()=>{
    sessionStorage.setItem('connection',JSON.stringify({url:'http://127.0.0.1:4319',token:'test-only-'.repeat(5)}));
    localStorage.setItem('pocket-code-workspace','codex');
    localStorage.setItem('pocket-code-language-v1','en');
  });
  await page.route('**/api/**',route=>{
    const req=route.request(),url=new URL(req.url()),endpoint=url.pathname.slice(4);
    const reply=(json:unknown)=>route.fulfill({json});
    if(endpoint==='/health')return reply({name:'Demo',roots:[root],version:'0.29.21',protocol:1});
    if(endpoint==='/providers')return reply([{id:'codex',name:'Codex',available:true,authenticated:true,models:[
      {id:'gpt-6.3-astra',name:'Astra',isDefault:true,reasoningEfforts:['high','persistent'],defaultReasoningEffort:'high',
        inputModalities:['image','audio','text'],serviceTiers:[{id:'priority',name:'Fast',description:'2x speed, increased usage'}]},
      {id:'other',name:'Other',inputModalities:['text']}
    ]}]);
    if(endpoint==='/uploads'){
      const body=req.postDataJSON();
      if(body.name==='audio.wav'){
        const audio=silentWav();expect(body.chunk).toBe(audio.toString('base64'));
        return reply({id:'synthetic-audio',name:body.name,size:audio.length});
      }
      expect(body.chunk).toBe(video.toString('base64'));
      return reply({id:'synthetic-file',name:body.name,size:video.length});
    }
    if(endpoint==='/message-attachment'){
      const path=url.searchParams.get('path')!;
      reads.push(path);expect(url.searchParams.get('mediaOffset')).toBe('0');
      return reply({name:path.split('\\').pop(),size:video.length,offset:0,mimeType:'video/webm',mtimeMs:100,data:video.toString('base64')});
    }
    if(endpoint==='/file'&&url.searchParams.get('path')===root+'\\demo\\index.html'){
      return reply({text:'<p>Demo ready</p>'});
    }
    if(endpoint==='/jobs'&&req.method()==='POST'){
      const body=req.postDataJSON();sent.push(body);
      if(sent.length>1)return reply({id:body.id,provider:'codex',cwd:root,status:'error',messages:[],errorCode:'codex_input_unavailable',
        error:'Video Understanding unavailable',partial:'',approvals:[],startedAt:Date.now(),revision:1,baseMessageCount:0});
      return reply({id:body.id,provider:'codex',cwd:root,status:'done',messages:[
        {id:'u',role:'user',blocks:[{type:'text',text:body.text},{type:'attachment',attachmentPath:root+'\\clip.webm'}]},
        {id:'a',role:'assistant',blocks:[{type:'text',text:'![Result](out/render.webm) [Demo](demo/)'}]},
      ],partial:'',approvals:[],startedAt:Date.now(),revision:1,baseMessageCount:0});
    }
    if(['/sessions','/jobs','/projects'].includes(endpoint))return reply([]);
    if(endpoint==='/updates/latest')return reply({enabled:false});
    return route.fulfill({status:404,json:{error:'No fixture'}});
  });
  await page.goto('http://127.0.0.1:5173');await newChat(page);
  const menu=page.locator('.composer-attach');
  await menu.click();await expect(page.getByRole('button',{name:/Video and audio.*512 MB/})).toBeVisible();
  await page.getByRole('button',{name:/Fast · one turn/}).click();
  await expect(page.getByRole('button',{name:'Reset speed'})).toBeVisible();
  await page.getByLabel('Codex reasoning effort').selectOption('persistent');
  await page.setViewportSize({width:320,height:700});
  const controls=await page.locator('.composer-tools button,.composer-tools select').evaluateAll(elements=>elements.map(element=>{
    const {x,width,height}=element.getBoundingClientRect();
    return {name:element.className,x,width,height};
  }));
  expect(controls.filter(item=>item.x<0||item.x+item.width>321||item.height<40||item.width<40)).toEqual([]);
  await page.setViewportSize({width:390,height:844});
  await menu.click();
  const picker=page.waitForEvent('filechooser');
  await page.getByRole('button',{name:/Video and audio/}).click();
  await (await picker).setFiles({name:'clip.webm',mimeType:'video/webm',buffer:video});
  const play=async()=>{
    const element=page.locator('video');
    await expect(element).toBeVisible();
    await expect.poll(()=>element.evaluate((v:HTMLVideoElement)=>v.videoWidth)).toBe(320);
    await element.evaluate(async(v:HTMLVideoElement)=>{v.muted=true;await v.play();});
    await expect.poll(()=>element.evaluate((v:HTMLVideoElement)=>v.currentTime)).toBeGreaterThan(0);
    await page.keyboard.press('Escape');await expect(element).toHaveCount(0);
  };
  await page.getByRole('button',{name:'Open clip.webm'}).click();await play();
  await page.getByLabel('Message Codex').fill('Make a clip');
  await page.getByRole('button',{name:'Send message',exact:true}).click();
  await expect.poll(()=>sent.length).toBe(1);
  expect(sent[0]).toMatchObject({serviceTier:'priority',reasoningEffort:'persistent',attachments:['synthetic-file']});
  await expect(page.getByRole('button',{name:'Reset speed'})).toHaveCount(0);
  await expect(page.locator('.message-attachment')).toBeVisible();
  expect(reads).toEqual([]);
  await page.locator('.message-attachment').click();await play();
  await page.getByRole('button',{name:'Play',exact:true}).click();await play();
  expect(reads).toEqual([root+'\\clip.webm',root+'\\out\\render.webm']);
  await expect(page.locator('.markdown').filter({hasText:'Result'}).last()).toHaveText('Result Demo');
  await chatMenu(page).click();await page.getByRole('menuitem',{name:'Results',exact:true}).click();
  const results=page.locator('.chat-outputs-panel');
  await results.getByRole('button',{name:'Agent',exact:true}).click();
  await results.getByRole('button',{name:'Video and audio 1'}).click();
  await results.getByRole('button',{name:/Result.*render.webm/}).click();
  await play();
  await results.getByRole('button',{name:'Web apps 1'}).click();
  await results.getByRole('button',{name:/Demo.*demo/}).click();
  await expect(results.locator('iframe')).toHaveCount(0);
  await results.getByRole('button',{name:'Start',exact:true}).click();
  await expect(results.frameLocator('iframe').getByText('Demo ready')).toBeVisible();
  await page.keyboard.press('Escape');await page.keyboard.press('Escape');
  await expect(results).toHaveCount(0);
  await menu.click();
  const again=page.waitForEvent('filechooser');
  await page.getByRole('button',{name:/Video and audio/}).click();
  await (await again).setFiles({name:'second.webm',mimeType:'video/webm',buffer:video});
  await page.getByLabel('Message Codex').fill('Describe changes');
  await page.getByRole('button',{name:'Send message',exact:true}).click();
  await expect(page.getByText('Video Understanding unavailable')).toBeVisible();
  await expect(page.getByLabel('Message Codex')).toHaveValue('Describe changes');
  await expect(page.getByRole('button',{name:'Open second.webm'})).toBeVisible();
  expect(sent[1]).not.toHaveProperty('serviceTier');
  await page.locator('input[type=file]').setInputFiles({name:'audio.wav',mimeType:'audio/wav',buffer:silentWav()});
  await page.getByRole('button',{name:'Open audio.wav'}).click();
  const audio=page.locator('audio');
  await expect.poll(()=>audio.evaluate((v:HTMLAudioElement)=>v.duration)).toBe(1);
  await audio.evaluate(async(v:HTMLAudioElement)=>{v.muted=true;await v.play();});
  await expect.poll(()=>audio.evaluate((v:HTMLAudioElement)=>v.currentTime)).toBeGreaterThan(0);
  await page.keyboard.press('Escape');await expect(audio).toHaveCount(0);
  await page.getByLabel('Codex model').selectOption('other');await menu.click();
  await expect(page.locator('.composer-add-menu')).not.toContainText(/Video and audio|Fast/);
});

test('Desktop opens a generated folder as an isolated HTML app beside the chat only on request',async({page})=>{
  await page.addInitScript(()=>{
    (window as any).branchMessages=[
      {id:'ask',role:'user',blocks:[{type:'text',text:'Make a small app.'}]},
      {id:'answer',role:'assistant',blocks:[{type:'text',text:'[Open demo](demo/) · [Video](demo/movie.mp4)'}]}
    ];
    (window as any).testFileTexts={
      'index.html':'<link rel="stylesheet" href="./style.css"><button>Count</button><script src="app.js"></script><script src="../outside.js"></script>',
      'style.css':'button{color:rgb(12, 34, 56)}',
      'app.js':'const button=document.querySelector("button");button.onclick=()=>{try{button.textContent=parent.document.title}catch{button.textContent="Isolated"}};'
    };
  });
  await desktop(page);
  await page.getByRole('button',{name:/claude · Interface review/}).click();
  const card=page.getByRole('region',{name:'Turn result'});
  await expect(card).toContainText('Delivered to demo');
  await expect(page.locator('.html-preview')).toHaveCount(0);
  await card.getByRole('button',{name:'Start',exact:true}).click();
  const panel=page.locator('.chat-side-panel'),frame=panel.frameLocator('iframe');
  await expect(panel.locator('iframe')).toHaveAttribute('sandbox','allow-scripts');
  await expect(frame.getByRole('button')).toHaveCSS('color','rgb(12, 34, 56)');
  await frame.getByRole('button').click();
  await expect(frame.getByRole('button')).toHaveText('Isolated');
  expect(await page.evaluate(()=>(window as any).desktopCalls.some((c:any)=>c.endpoint?.includes('outside.js')))).toBe(false);
  await panel.locator('.segmented button').last().click();
  await expect(panel.locator('iframe')).toHaveCount(0);await expect(panel.locator('pre')).toContainText('app.js');
  await expect(page.getByLabel('Message Claude',{exact:true})).toBeEditable();
});
