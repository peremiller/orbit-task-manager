import {verify} from "node:crypto"
import {neon} from "@neondatabase/serverless"

export const runtime="nodejs"
const publicKey="-----BEGIN PUBLIC KEY-----\nMFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAE36PKk1/zjRWTKEfwhAix0bbnUHE3\nbkuEGefVkissjF4h3MNNnptf1DDmcLq0QjnDCeay2TxqPLcscGySfgl/Kw==\n-----END PUBLIC KEY-----\n"
type RecordData = Record<string, unknown>
type InputRow = { id:string, title:string, project:string, category:string, day:string, at:string, repeat:string, active:boolean, status:string, priority:string, optional:boolean, done:boolean, until:string }
const root="https://dayline-planner.ajmillertperez562.chatgpt.site/?task="
const normal=(x:unknown)=>String(x||"").normalize("NFKC").trim().replace(/\s+/g," ").toLowerCase()
function mergeDayline(tasks:RecordData[], projects:RecordData[], rows:InputRow[], revision:number, today:string){
 const seen=new Set<string>(), skipped:string[]=[]
 let added=0,changed=0,matched=0
 const updated=[...tasks],groups=[...projects]
 let nextId=Math.max(Date.now(),...tasks.map(t=>Number(t.id)||0))+1
 const tomorrow=new Date(Date.parse(today)+86400000).toISOString().slice(0,10)
 for(const item of rows){
  if(!/^[a-zA-Z0-9_-]{1,96}$/.test(item.id)||seen.has(item.id)||!item.title.trim()||!item.project.trim())throw Error("Invalid source")
  seen.add(item.id)
  const link=root+encodeURIComponent(item.id)
  const due=!item.day?"Someday":item.day===today?"Today":item.day===tomorrow?"Tomorrow":item.day
  const title=item.title.trim()
  const hits=updated.filter(t=>t.daylineId===item.id||String(t.notes||"").split(/\s+/).includes(link))
  if(hits.length>1){skipped.push(item.id);continue}
  const old=hits[0]
  if(!old&&!item.active)continue
  if(!old&&updated.some(t=>!t.daylineId&&normal(t.title)===normal(title)&&(normal(t.project)===normal(item.project)||t.due===due||t.due===item.day))){skipped.push(item.id);continue}
  if(old&&(Number(old.daylineRev)>revision||String(old.daylineAsOf||"")>today)){skipped.push(item.id);continue}
  const prev=old?.daylineSource as InputRow|undefined
  const group=groups.find(p=>normal(p.name)===normal(item.project))
  if(group?.disabled===true&& !old){skipped.push(item.id);continue}
  if(!group&&(!prev||prev.project!==item.project)){
   groups.push({id:"dl-"+nextId++,name:item.project,category:item.category,description:"Dayline",color:"#4978ba"})
  }
  const status=!item.active?"na":item.done?"done":item.status==="In progress"?"in-progress":"todo"
  const hh=Number(item.at.slice(0,2))
  const time=item.at?String(hh%12||12)+item.at.slice(2)+(hh<12?" AM":" PM"):"Any time"
  const first=!prev
  const out:RecordData=old?{...old}:{id:nextId++,notes:link,createdAt:new Date().toISOString(),duration:10,recurrence:"none",subtasks:[],labels:["Dayline"]}
  if(first||prev.title!==title)out.title=title
  if(first||prev.project!==item.project)out.project=group?.name||item.project
  if(first||prev.priority!==item.priority)out.priority=item.priority
  if(first||prev.at!==item.at)out.time=time
  if(first||prev.repeat!==item.repeat||prev.optional!==item.optional)out.labels=[...new Set([...(Array.isArray(out.labels)?out.labels:[]).filter(x=>!["DL Daily","DL Weekly","DL Weekdays","DL Monthly","DL Optional"].includes(x)),"Dayline",...(item.repeat==="Once"?[]:["DL "+item.repeat]),...(item.optional?["DL Optional"]:[])])]
  if(first||prev.day!==item.day||old?.daylineAsOf!==today)out.due=due
  if(first||prev.active!==item.active||prev.done!==item.done||prev.status!==item.status||(prev.day!==item.day&&item.repeat!=="Once")){
    out.status=status;out.completed=status==="done"
    if(out.completed)out.completedAt=new Date().toISOString()
    else delete out.completedAt
  }
  // The planner owns the recurrence. Orbit never generates another copy.
  out.recurrence="none"
  out.daylineId=item.id;out.daylineSource=item;out.daylineAsOf=today;out.daylineRev=revision
  if(old){
   const same=!!prev&&Object.keys(item).every(k=>prev[k as keyof InputRow]===item[k as keyof InputRow])
   if(!same||out.due!==old.due||out.recurrence!==old.recurrence){
     updated[updated.indexOf(old)]=out;changed++
   }
  }else{updated.push(out);added++}
  matched++
 }
 if(updated.length>2000||groups.length>500)throw Error("Workspace limit")
 return {tasks:updated,projects:groups,added,changed,matched,skipped}
}

export async function POST(request:Request){
 const reply=(data:object,status=200)=>Response.json(data,{status,headers:{"Cache-Control":"no-store"}})
 const signature=request.headers.get("x-dayline-signature")
 if(!signature||Number(request.headers.get("content-length"))>850000)return reply({},403)
 try{
  const raw=await request.text()
  if(Buffer.byteLength(raw)>850000||!verify("sha256",Buffer.from(raw),{key:publicKey,dsaEncoding:"ieee-p1363"},Buffer.from(signature,"base64")))return reply({},403)
  const {aud,issued,revision,rows}=JSON.parse(raw)
  if(aud!=="orbit-dayline-v1"||!Number.isSafeInteger(issued)||Math.abs(Date.now()-issued)>120000||!Number.isSafeInteger(revision)||revision<0||!Array.isArray(rows)||rows.length>2000)return reply({},400)
  const id=process.env.ORBIT_ADMIN_USER_ID||"aj-miller"
  if(id!=="aj-miller")return reply({},403)
  const sql=neon(process.env.DATABASE_URL!)
  const today=new Date(issued+28800000).toISOString().slice(0,10)
  for(let retry=0;retry<3;retry++){
    const [w]=await sql`SELECT revision,tasks,projects FROM orbit_workspaces WHERE user_id=${id}`
    if(!w)return reply({},409)
    const {tasks,projects,...counts}=mergeDayline(w.tasks,w.projects,rows,revision,today)
    if(!counts.added&&!counts.changed)return reply(counts)
    const saved=await sql`WITH prior AS (
      SELECT * FROM orbit_workspaces WHERE user_id=${id} AND revision=${w.revision} FOR UPDATE
    ), archived AS (
      INSERT INTO orbit_workspace_history(user_id,tasks,projects,goals,schedule,focus_timer,focus_history,work_tracking,kanban_columns,revision,workspace_updated_at)
      SELECT user_id,tasks,projects,goals,schedule,focus_timer,focus_history,work_tracking,kanban_columns,revision,updated_at FROM prior RETURNING user_id
    )
    UPDATE orbit_workspaces w SET tasks=${JSON.stringify(tasks)}::jsonb,projects=${JSON.stringify(projects)}::jsonb,revision=w.revision+1,updated_at=now()
    FROM archived a WHERE w.user_id=a.user_id AND w.revision=${w.revision} RETURNING w.revision`
    if(saved.length===1)return reply(counts)
  }
  return reply({},409)
 }catch{return reply({},503)}
}
