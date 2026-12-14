const { app } = require('electron');
process.on('uncaughtException',error=>{console.error(error);app.exit(1);});
const fs = require('fs'), path = require('path'), assert = require('assert').strict;
const { createHash } = require('crypto');
const { deflateSync, inflateSync } = require('zlib');
const { usage } = require('./helpers/performance.cjs');
const work = process.argv[2], count = Number(process.argv[3]), root = path.dirname(work);
assert([1,4].includes(count) && path.dirname(root)===path.resolve('.test-artifacts') &&
  /^native-core-weekly-memory-\w+$/.test(path.basename(root)) && fs.realpathSync(work)===work);
app.setPath('userData',path.join(work,'profile'));
const { WeeklyLocalizationCache } = require(path.join(root,'weekly-localization-cache.js'));
const { WeeklyLocalizationResponses } = require(path.join(root,'weekly-localization-response.js'));
const sha = data => createHash('sha256').update(data).digest('hex');
const entries = [{member:'config/skill/SkillCFG.cfg',rowId:'1',field:'name',source:'source',translation:'合成译文'}];
const rules = {kind:'archive',entries,digest:sha(JSON.stringify(entries))};
const worker=path.join(root,'weekly-localization-worker.js'), directory=path.join(work,'cache');
const memory = () => usage({[process.pid]:'electron'})[0];

async function measure() {
  const cache=new WeeklyLocalizationCache(directory,worker);
  const samples=JSON.parse(fs.readFileSync(path.join(root,'samples.json'))).slice(0,count);
  const inputs=samples.map((_,i)=>{
    const raw=fs.readFileSync(path.join(root,'input-'+i));
    // Nonzero offset exercises both ends of structured cloning.
    return Buffer.concat([Buffer.from([1]),raw,Buffer.from([2])]).subarray(1,raw.length+1);
  });
  const before=memory(),start=process.hrtime.bigint();
  const results=await Promise.all([...inputs,inputs[0]].map(input=>cache.apply(input,rules)));
  const elapsedMs=Number(process.hrtime.bigint()-start)/1e6,after=memory();
  assert(results.pop().shared);
  const outputs=[];
  for(const [i,result] of results.entries()) {
    assert.equal(result.cache,'miss');assert(!result.shared && !result.cacheWriteFailed);
    assert.equal(result.report.rewritten,1);
    assert.equal(result.inputDigest,samples[i].input);
    assert.equal(sha(inputs[i]),samples[i].input);
    assert.equal(sha(inflateSync(result.body)),samples[i].output);
    const outputDigest=sha(result.body);
    const key='archive-'+samples[i].input+'-'+rules.digest+'-v1';
    const metadata=Buffer.from(JSON.stringify({key,outputDigest,report:result.report}));
    const length=Buffer.alloc(4);length.writeUInt32BE(metadata.length);
    const payload=Buffer.concat([length,metadata,result.body]);
    const envelope=Buffer.concat([Buffer.from(sha(payload),'hex'),payload]);
    const file=path.join(directory,key);
    assert(fs.readFileSync(file).equals(envelope),'cache format changed');
    outputs.push({outputDigest,envelope:sha(envelope)});
    const hit=await cache.apply(inputs[i],rules);
    assert.equal(hit.cache,'hit');assert(hit.body.equals(result.body));
    if(i===0) {
      fs.appendFileSync(file,'corrupt');
      const rebuilt=await cache.apply(inputs[i],rules);
      assert.equal(rebuilt.cache,'rebuilt');assert(rebuilt.body.equals(result.body));
      assert(fs.readFileSync(file).equals(envelope));
    }
  }
  const blocked=path.join(work,'blocked');
  fs.writeFileSync(blocked,'retain');
  const uncached=await new WeeklyLocalizationCache(blocked,worker).apply(inputs[0],rules);
  assert(uncached.cacheWriteFailed && uncached.body.equals(results[0].body));
  assert.equal(fs.readFileSync(blocked,'utf8'),'retain');
  // Simulate an interrupted write after publishing the temporary header.
  // The previous damaged file must survive, with no partial replacement.
  const interrupted=path.join(work,'interrupted');
  fs.mkdirSync(interrupted);
  const file=path.join(interrupted,'archive-'+samples[0].input+'-'+rules.digest+'-v1');
  fs.writeFileSync(file,'previous');
  const open=fs.promises.open;
  let writes=0;
  try {
    fs.promises.open=async (...args)=>{
      const handle=await open(...args);
      if(path.dirname(args[0])!==interrupted)return handle;
      const write=handle.writeFile.bind(handle);
      handle.writeFile=async bytes=>{
        if(++writes===2)throw Error('fixture write failure');
        return write(bytes);
      };
      return handle;
    };
    const failed=await new WeeklyLocalizationCache(interrupted,worker).apply(inputs[0],rules);
    assert(failed.cacheWriteFailed && failed.body.equals(results[0].body));
  } finally {fs.promises.open=open;}
  assert.equal(writes,2);
  assert.deepEqual(fs.readdirSync(interrupted),[path.basename(file)]);
  assert.equal(fs.readFileSync(file,'utf8'),'previous');
  // An empty detail table exercises the pooled-buffer and no-rewrite path.
  const empty=deflateSync(Buffer.from([10,11,1,1]));
  const detail={kind:'detail',entries:[],digest:sha('[]')};
  const unchanged=await cache.apply(empty,detail);
  assert(!unchanged.cacheWriteFailed && unchanged.body.equals(empty));
  assert.equal((await cache.apply(empty,detail)).cache,'hit');
  const original=await cache.apply(inputs[0],{...rules,entries:[],digest:sha('[]')});
  assert(original.report.rewritten===0 && original.body.equals(inputs[0]));
  const responses=new WeeklyLocalizationResponses([rules],cache,5000);
  const url='https://cdnnaruto-pt.oasgames.com/PT_NarutoAlpha9.41Build300/config/archives/item1.pkg';
  const commands=[];
  const fallback=await responses.respond({async sendCommand(name){
    commands.push(name);
    return {base64Encoded:true,body:inputs[0].subarray(0,100).toString('base64')};
  }},{requestId:'1',request:{url,method:'GET'},responseStatusCode:200},responses.match(url));
  assert.equal(fallback.outcome,'fallback');assert.equal(fallback.stage,'convert');
  assert.deepEqual(commands,['Fetch.getResponseBody','Fetch.continueRequest']);
  fs.writeFileSync(path.join(work,'result.json'),JSON.stringify({before,after,elapsedMs,outputs,
    peakMiB:after.lifetimePeakMiB, timings:results.map(x=>x.timings),electron:process.versions.electron}));
}
app.whenReady().then(measure).then(()=>app.exit(0),error=>{console.error(error);app.exit(1);});
