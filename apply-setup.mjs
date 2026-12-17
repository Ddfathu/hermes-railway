import fs from 'node:fs';
const f='/data/setup.json'; if(!fs.existsSync(f)) process.exit(0);
const s=JSON.parse(fs.readFileSync(f,'utf8'));
const out=[];
for(const [k,v] of Object.entries({BRAIN_BASE_URL:s.baseUrl,BRAIN_API_KEY:s.apiKey,BRAIN_MODEL:s.model,BOT_TOKEN:s.botToken,BOT_USERNAME:s.botUsername,GEMINI_API_KEY:s.geminiKey}))
  if(v) out.push(`export ${k}=${JSON.stringify(String(v))}`);
fs.writeFileSync('/data/setup.env.sh',out.join('\n')+'\n',{mode:0o600});
// patch config model
const cfg='/data/.hermes/config.yaml';
if(fs.existsSync(cfg)&&(s.baseUrl||s.model)){
 let t=fs.readFileSync(cfg,'utf8');
 if(s.model)t=t.replace(/^(\s*default:).*/m,`$1 '${s.model}'`);
 t=t.replace(/^(\s*provider:).*/m,'$1 custom');
 if(s.baseUrl)t=t.replace(/^(\s*base_url:).*/gm,`$1 ${s.baseUrl}`);
 fs.writeFileSync(cfg,t);
}
