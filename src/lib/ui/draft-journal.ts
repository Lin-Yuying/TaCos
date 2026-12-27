type Snapshot={draftSnapshot:1;revision:string;value:unknown};
type Patch={at:number;remove:number;insert:string};
type Journal={revision:string;patches:Patch[]};
export const journalKey=(key:string)=>`${key}.journal`;
function snapshot(raw:string|null):Snapshot|undefined{try{const value=JSON.parse(raw??"null");return value?.draftSnapshot===1?value:undefined;}catch{return;}}
function readJournal(key:string):Journal|null{try{const parsed=JSON.parse(localStorage.getItem(journalKey(key))??"null");return parsed&&typeof parsed.revision==="string"&&Array.isArray(parsed.patches)?parsed as Journal:null;}catch{return null;}}
export function readDraft(key:string):string|null {
  const raw=localStorage.getItem(key),base=snapshot(raw);if(!base)return raw;
  let value=base.value;
  if(typeof value==="string"){
    const journal=readJournal(key);
    if(journal?.revision===base.revision){let text=value;for(const patch of journal.patches)text=text.slice(0,patch.at)+patch.insert+text.slice(patch.at+patch.remove);value=text;}
  }
  return JSON.stringify(value);
}
function randomRevision():string{
  if(typeof crypto!=="undefined"&&typeof crypto.randomUUID==="function")return crypto.randomUUID();
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2,12)}`;
}
/** Each accepted edit first writes a small durable splice; snapshots compact that journal. */
export function writeDraft(key:string,value:unknown){
  const raw=localStorage.getItem(key),base=snapshot(raw);
  if(typeof value==="string"&&typeof base?.value==="string"){
    let old="";
    try{old=JSON.parse(readDraft(key)??'""') as string;}catch{old=base.value;}
    if(old===value)return;
    let at=0,end=0;while(at<old.length&&at<value.length&&old[at]===value[at])at++;
    while(end<old.length-at&&end<value.length-at&&old[old.length-1-end]===value[value.length-1-end])end++;
    const stored=readJournal(key);
    const journal:Journal=stored?.revision===base.revision?stored:{revision:base.revision,patches:[]};
    journal.patches.push({at,remove:old.length-at-end,insert:value.slice(at,value.length-end)});
    const encoded=JSON.stringify(journal);
    if(journal.patches.length<64&&encoded.length<65536){localStorage.setItem(journalKey(key),encoded);return;}
  }
  localStorage.setItem(key,JSON.stringify({draftSnapshot:1,revision:randomRevision(),value} satisfies Snapshot));
  // Keep the old journal: a different tab may already have appended to this new
  // snapshot. Revision checks ignore the old generation without deleting newer work.
}
export function removeDraft(key:string){localStorage.removeItem(key);localStorage.removeItem(journalKey(key));}
