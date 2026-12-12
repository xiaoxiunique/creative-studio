const { BrowserWindow, session } = require('electron')
const { execFile, spawn } = require('node:child_process')
const { promisify } = require('node:util')
const { once } = require('node:events')
const { createHash } = require('node:crypto')
const fs = require('node:fs/promises')
const path = require('node:path')
const { pathToFileURL } = require('node:url')

const run = promisify(execFile)
const root = path.join(__dirname, 'output')
const source = path.resolve(__dirname, '../../../docs/creative-views-2026-12-12.html')
const hash = async file => createHash('sha256').update(await fs.readFile(file)).digest('hex')
const fps = 20, duration = 6
const scenes = [
  ['看数据', '同一条作品，我想用三种方式看它。'],
  ['查发布', '发出去，不代表每个平台的数据都能对上。'],
  ['找镜头', '想改一个镜头，点一下章节就能定位。'],
  ['记住偏好', '下次打开另一条作品，还是我选的视角。']
]

async function list() {
  await fs.mkdir(root, {recursive:true})
  const names = (await fs.readdir(root)).filter(n=>/^v\d+$/.test(n))
  return Promise.all(names.sort((a,b)=>Number(a.slice(1))-Number(b.slice(1))).map(async id =>
    JSON.parse(await fs.readFile(path.join(root, id, 'manifest.json'),'utf8'))))
}

// Runs only in the isolated recording target. No filesystem or IPC access.
async function prepare(index, alternate, title, caption) {
  const q = s => document.querySelector(s)
  const mode = n => document.querySelectorAll('.modes button')[n].click()
  const pick = n => { q('#pick').selectedIndex=n; q('#pick').dispatchEvent(new Event('change')) }
  const chapter = n => document.querySelectorAll('.chips button')[n].click()
  if (index===1 && alternate) pick(1)
  if (index>=2) mode(2)
  if (index===3) { q('#pin').click(); chapter(3) }
  const style=document.createElement('style')
  style.textContent='body{padding-bottom:800px}main{padding-top:12px}h1{margin-top:12px;font-size:38px}.bar{margin:12px 0}main>p,footer{display:none}.title{padding:14px 25px}.inside{padding:14px 25px}.modes button{transition:none}::-webkit-scrollbar{display:none}'
  document.head.append(style)
  const captionBar=document.createElement('aside')
  captionBar.style='position:fixed;inset:auto 0 0;z-index:99;background:#142623;color:white;height:108px;display:flex;align-items:center;padding:0 10%;gap:45px;font-size:31px;font-weight:600;border-top:4px solid #d9ee96'
  const label=document.createElement('span')
  label.style='font-size:18px;color:#d9ee96;letter-spacing:1px'
  label.textContent='0'+(index+1)+' / '+title
  captionBar.append(label,caption)
  const cursor=document.createElement('div')
  cursor.style='position:fixed;z-index:100;border-radius:50%;background:#ef613f;border:3px solid white;box-shadow:0 1px 8px #1226;width:21px;height:21px;pointer-events:none;transform:translate(-50%,-50%)'
  document.body.append(captionBar,cursor)
  await document.fonts.ready
  let lastAction=-1
  window.frameAt = async f => {
    const progress = Math.min(1, f/30), eased=progress*progress*(3-2*progress)
    scrollTo(0,index===0 ? 55*eased : q('.bar').offsetTop-16)
    let target
    if (index===0) target=q('.box .big')
    if (index===1) target=document.querySelectorAll('.modes button')[1]
    if (index===2) target=document.querySelectorAll('.chips button')[alternate?8:4]
    if (index===3) target=q('#pick')
    if(!target)throw new Error('未找到录制目标')
    const r=target.getBoundingClientRect()
    cursor.style.left=(640+(r.x+r.width*.5-640)*eased)+'px'
    cursor.style.top=(335+(r.y+r.height*.5+14-335)*eased)+'px'
    cursor.style.scale=f>=30&&f<34?'1.65':'1'
    if(f>=30 && lastAction<0){
      lastAction=30
      if(index===1)mode(1)
      if(index===2)chapter(alternate?8:4)
      if(index===3)pick(1)
    }
    await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))
    if(f===35){
      const selected=q('.modes [aria-pressed=true]')?.textContent
      if(selected!==['日常简报','发布核对','分段审阅','分段审阅'][index] ||
        (index===2 && !q('#focus').textContent.includes(alternate?'赔偿':'午夜')) ||
        (index===3 && !q('#name').textContent.includes('南非'))) throw new Error('画面状态未通过校验')
      return [selected,q('#name').textContent,q('#focus')?.textContent||'']
    }
  }
}

async function capture(wc,index,alternate,out) {
  await wc.loadFile(source)
  await wc.executeJavaScript('('+prepare.toString()+')(...'+JSON.stringify([index,alternate,...scenes[index]])+')')
  const encoder = spawn('ffmpeg',['-v','error','-y','-f','rawvideo','-pixel_format','bgra','-video_size','1280x800','-framerate',String(fps),'-i','pipe:0','-c:v','libx264','-pix_fmt','yuv420p','-preset','veryfast','-crf','16','-an',out],{stdio:['pipe','ignore','inherit']})
  const done = once(encoder,'close')
  encoder.stdin.on('error',()=>{})
  let image, evidence
  try {
    for(let f=0;f<duration*fps;f++){
      if(f<=35){
        const result=await wc.executeJavaScript('frameAt('+f+')')
        if(result)evidence=result
        const shot=await wc.capturePage(undefined,{stayHidden:true})
        if(shot.isEmpty())throw new Error('未捕获到画面')
        image=shot.resize({width:1280,height:800,quality:'best'}).toBitmap({scaleFactor:1})
        if(image.length!==1280*800*4)throw new Error('像素比例与编码器不一致')
      }
      if(encoder.exitCode!==null||encoder.stdin.destroyed) throw new Error('视频编码提前结束')
      await new Promise((resolve,reject)=>encoder.stdin.write(image,e=>e?reject(e):resolve()))
    }
    encoder.stdin.end()
    if((await done)[0]!==0||!evidence)throw new Error('录制未完成')
    return evidence
  } finally { if(encoder.exitCode===null)encoder.kill() }
}

async function narrate(dir) {
  const args=[]
  for(const [i,[,line]] of scenes.entries()){
    const file=path.join(dir,i+'.aiff')
    await run('/usr/bin/say',['-v','Tingting','-r','215','-o',file,line])
    const {stdout}=await run('ffprobe',['-v','error','-show_entries','format=duration','-of','csv=p=0',file])
    if(!(Number(stdout)>0 && Number(stdout)<duration-.2))throw new Error('旁白时长超出镜头范围')
    args.push('-i',file)
  }
  const mix=scenes.map((_,i)=>'['+i+':a]adelay=180:all=1,apad,atrim=duration='+duration+'[a'+i+']').join(';')+';[a0][a1][a2][a3]concat=n=4:v=0:a=1[a]'
  await run('ffmpeg',['-v','error',...args,'-filter_complex',mix,'-map','[a]','-ar','48000','-c:a','aac',path.join(dir,'voice.m4a')])
  for(const i of scenes.keys())await fs.unlink(path.join(dir,i+'.aiff'))
}

async function render(base,replace,progress){
  const all=await list(), prev=all.at(-1)
  if((prev?.id??null)!==base) throw new Error('版本已变化，请刷新再编辑')
  if(prev && ![1,2].includes(replace))throw new Error('本轮仅支持更换第 2、3 段')
  const id='v'+String(all.length+1).padStart(3,'0')
  const dir=await fs.mkdtemp(path.join(root,'.work-'))
  const before=prev && path.join(root,prev.id)
  let win
  try {
    const digest=await hash(source)
    if(prev && prev.sourceHash!==digest)throw new Error('录制源已变化，不能混用旧镜头')
    const isolated=session.fromPartition('capture:'+id)
    isolated.setPermissionRequestHandler((_,__,cb)=>cb(false))
    isolated.webRequest.onBeforeRequest((d,cb)=>cb({cancel:d.url!==pathToFileURL(source).href}))
    win=new BrowserWindow({width:1280,height:800,useContentSize:true,show:false,webPreferences:{session:isolated,sandbox:true,contextIsolation:true,nodeIntegration:false,backgroundThrottling:false}})
    win.webContents.setWindowOpenHandler(()=>({action:'deny'}))
    const shots=[]
    for(const [i,[title,line]] of scenes.entries()){
      const file='shot-'+i+'.mp4', out=path.join(dir,file)
      const prior=prev?.shots[i],changed=!prev||replace===i
      const alternate=prev && changed ? !prior.alternate : !!prior?.alternate
      let evidence=prior?.evidence
      if(changed){
        progress('正在采集 '+(i+1)+' / 4 · '+title)
        evidence=await capture(win.webContents,i,alternate,out)
      }else{
        await fs.copyFile(path.join(before,file),out)
        if(await hash(out)!==prior.hash)throw new Error('原始镜头被改动')
      }
      shots.push({title,line,file,alternate,evidence,hash:await hash(out)})
    }
    progress('合成旁白与视频')
    const voice=path.join(dir,'voice.m4a')
    if(prev)await fs.copyFile(path.join(before,'voice.m4a'),voice)
    else await narrate(dir)
    const voiceHash=await hash(voice)
    if(prev && voiceHash!==prev.voiceHash)throw new Error('旁白文件已变化')
    await fs.writeFile(path.join(dir,'cuts.txt'),shots.map(s=>'file '+s.file).join('\n'))
    await run('ffmpeg',['-v','error','-f','concat','-safe','1','-i','cuts.txt','-i','voice.m4a','-map','0:v','-map','1:a','-c','copy','-movflags','+faststart','film.mp4'],{cwd:dir})
    const result={id,base,replace,duration,sourceHash:digest,shots,voiceHash,filmHash:await hash(path.join(dir,'film.mp4'))}
    await fs.writeFile(path.join(dir,'manifest.json'),JSON.stringify(result,null,2))
    await fs.rename(dir,path.join(root,id))
    return result
  }finally{
    win?.destroy()
    await fs.rm(dir,{recursive:true,force:true})
  }
}
module.exports={render,list,root}
