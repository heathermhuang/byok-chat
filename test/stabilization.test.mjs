import test from 'node:test'
import assert from 'node:assert/strict'
import worker from '../src/worker.ts'
import { parseModelList, getModelCapabilities } from '../src/lib/model-utils.ts'
import { PROVIDER_PRESETS } from '../src/lib/providers.ts'

const profile = { provider:'custom', baseUrl:'https://example.test/v1', model:'fixture', apiKey:'test-only' }
const messages = [{role:'user',content:'private prompt'}]
function post(route, body, upstream, headers = {}) {
  return worker.fetch(new Request('https://staging.byok.chat/api/'+route, {
    method:'POST', headers:{'content-type':'application/json',...headers}, body:JSON.stringify(body),
  }), { UPSTREAM_FETCH:upstream, VIDEO_POLL_DELAYS_MS:'0' })
}
const reply = (body, status=200) => async () => Response.json(body,{status})

test('a large catalog stays valid and omits unneeded upstream metadata', async () => {
  const res = await post('models',profile,reply({data:[{id:'large',description:'x'.repeat(1100000),architecture:{output_modalities:['image']}},{id:'last'}]}))
  const models = parseModelList(await res.json())
  assert.equal(models.length,2)
  assert.equal(models[0].raw.description,undefined)
  assert.deepEqual(getModelCapabilities(models[0]),['image_generation'])
})
test('models envelope, string IDs and duplicate IDs use the same parser', () => {
  assert.deepEqual(parseModelList({models:[{name:'one'},'two',{id:'one'}]}).map(m=>m.id),['one','two'])
})
test('a 200 provider refusal cannot pass diagnostics or produce a chat reply', async () => {
  const failed = reply({error:{message:'insufficient quota'}})
  const r = await post('diagnostics',profile,failed)
  assert.notEqual((await r.json()).checks.find(c=>c.label==='Chat endpoint').status,'ok')
  const chat = await post('chat',{profile,messages},failed)
  assert.equal(chat.ok,false)
  assert.equal((await chat.json()).error.code,'quota')
})
test('a malformed 200 response cannot become a successful chat or image', async () => {
  for (const [path,body] of [['chat',{profile,messages}],['media',{...profile,mode:'image_generation',prompt:'fixture'}]]) {
    const r = await post(path,body,async()=>new Response('<html>gateway</html>'))
    assert.equal(r.status,502)
    assert.equal((await r.json()).error.code,'invalid_response')
  }
})
test('a transient first video poll preserves the paid job and never replays POST', async () => {
  const calls=[]
  const r=await post('media',{...profile,mode:'video_generation',prompt:'fixture'},async (_,init)=>{
    calls.push(init.method)
    return init.method==='POST'?Response.json({id:'task',status:'queued'}):new Response('',{status:503})
  })
  assert.equal((await r.json()).pendingJob?.requestId,'task')
  assert.deepEqual(calls,['POST','GET'])
})
test('a failed video submission does not poll or masquerade as a completed generation', async () => {
  let calls=0
  const r=await post('media',{...profile,mode:'video_generation',prompt:'fixture'},async ()=>{
    calls++
    return Response.json({id:'task',status:'failed'})
  })
  assert.equal(calls,1)
  assert.equal(r.status,502)
})
test('unavailable catalog produces a safe actionable manual fallback without a retry',async()=>{
  let calls=0
  const r=await post('models',profile,async()=>{calls++;return new Response('private prompt',{status:530})})
  assert.equal(r.status,530)
  const body=await r.json()
  assert.equal(body.error.code,'upstream_unavailable')
  assert.match(body.error.message,/model ID/i)
  assert.doesNotMatch(JSON.stringify(body),/private prompt/)
  assert.equal(calls,1)
})

for (const preset of PROVIDER_PRESETS) {
  test(preset.label+' routes a direct chat probe using the expected provider headers', async () => {
    const p={...profile,baseUrl:preset.baseUrl || profile.baseUrl,provider:preset.id,model:preset.defaultModel || 'fixture'}
    const calls=[]
    const response=await post('diagnostics',p,async(url,options)=>{
      const request=new Request(url,options)
      const anthropic=preset.id==='claude'
      assert.equal(request.headers.get(anthropic?'x-api-key':'authorization'),anthropic?p.apiKey:'Bearer '+p.apiKey)
      assert.equal(options.redirect,'manual')
      calls.push(url)
      if(request.method==='GET')return Response.json({models:[p.model]})
      assert.equal((await request.json()).model,p.model)
      return Response.json(anthropic?{content:[{type:'text',text:'OK'}]}:{choices:[{message:{content:'OK'}}]})
    })
    const result=await response.json()
    assert.equal(result.checks.find(c=>c.label==='Chat endpoint').status,'ok')
    assert.deepEqual(calls,[...(preset.paths.models?[p.baseUrl+'/'+preset.paths.models]:[]),p.baseUrl+'/'+preset.paths.chat])
  })
}
for(const provider of ['openai','openrouter']){
  test(provider+' accepts a video once and retrieves the MP4 without a credential URL', async()=>{
    const body={...profile,provider,model:'sora-2',mode:'video_generation',prompt:'demo'}
    const calls=[]
    const upstream=async(url,options)=>{
      const r=new Request(url,options)
      assert.equal(r.headers.get('authorization'),'Bearer test-only')
      calls.push(r.method+' '+url)
      if(url.includes('/content'))return new Response('fixture',{headers:{'content-type':'video/mp4'}})
      return Response.json({id:'video_1',status:r.method==='POST'?'queued':'completed'})
    }
    const completed=await (await post('media',body,upstream)).json()
    assert.equal(completed.attachments[0].contentId,'video_1')
    assert.equal(completed.pendingJob,undefined)
    assert.doesNotMatch(JSON.stringify(completed),/test-only/)
    const mp4=await post('media/status',{...body,requestId:'video_1',content:true},upstream)
    assert.equal(await mp4.text(),'fixture')
    assert.equal(mp4.headers.get('cache-control'),'no-store')
    assert.deepEqual(calls,['POST '+body.baseUrl+'/videos','GET '+body.baseUrl+'/videos/video_1','GET '+body.baseUrl+'/videos/video_1/content'+(provider==='openrouter'?'?index=0':'')])
  })
}
test('public catalog exception is limited to the canonical OpenRouter list', async()=>{
  let calls=0
  const upstream=async(url,options)=>{
    calls++
    assert.equal(url,'https://openrouter.ai/api/v1/models')
    assert.equal(new Headers(options.headers).has('authorization'),false)
    return Response.json({data:[]})
  }
  const body={provider:'openrouter',baseUrl:'https://openrouter.ai/api/v1'}
  assert.equal((await post('models',body,upstream)).status,200)
  assert.equal((await post('models',{...body,baseUrl:profile.baseUrl},upstream)).status,400)
  assert.equal(calls,1)
})
test('telemetry accepts only fixed milestones and never logs workspace data',async t=>{
  const logs=[]
  t.mock.method(console,'info',event=>logs.push(event))
  await post('chat',{profile:{...profile,provider:'arbitrary'},messages},reply({error:{message:'private prompt'}},429))
  const active = milestone=>worker.fetch(new Request('https://staging.byok.chat/api/activation',{method:'POST',headers:{origin:'https://staging.byok.chat','x-byok-milestone':milestone}}),{})
  assert.equal((await active('first_reply')).status,204)
  assert.equal((await active('arbitrary')).status,400)
  assert.equal(logs[0].result,'rate_limited')
  assert.equal(logs[1].result,'first_reply')
  assert.doesNotMatch(JSON.stringify(logs),/arbitrary|private prompt|test-only|example.test|fixture/)
})

test('activation accepts a zero-length stream and rejects data or another origin',async()=>{
  const origin='https://staging.byok.chat'
  const signal=(body,source=origin)=>worker.fetch(new Request(origin+'/api/activation',{
    method:'POST',body,headers:{origin:source,'x-byok-milestone':'first_probe'},
  }),{})
  assert.equal((await signal('')).status,204)
  assert.equal((await signal('x')).status,400)
  assert.equal((await signal('','https://other.example')).status,400)
})
