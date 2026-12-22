export const labels={
  document_type:'Document type',jurisdiction:'Issuing jurisdiction',
  name:'Name',licence_number:'Licence number',card_number:'Card number',
  date_of_birth:'Date of birth',expiry_date:'Expiry date',address:'Address',
  licence_type:'Vehicle class',conditions:'Conditions'
}
const jurisdictions={
  NSW:'NEW SOUTH WALES',QLD:'QUEENSLAND',WA:'WESTERN AUSTRALIA',SA:'SOUTH AUSTRALIA',
  TAS:'TASMANIA',NT:'NORTHERN TERRITORY',ACT:'AUSTRALIAN CAPITAL TERRITORY',VIC:'VICTORIA'
}

const date=s=>{
  const m=s.match(/^(\d{1,2})[ .\/-]([A-Z]{3}|\d{1,2})[ .\/-](\d{4})$/)
  if(!m)return null
  const day=+m[1],year=+m[3],month=+m[2]||1+'JAN FEB MAR APR MAY JUN JUL AUG SEP OCT NOV DEC'.split(' ').indexOf(m[2])
  const d=new Date(Date.UTC(year,month-1,day))
  if(year<1900||d.getUTCDate()!==day||d.getUTCMonth()!==month-1)return null
  return [day,month,year].map(v=>String(v).padStart(2,'0')).join('/')
}
const unknown=()=>({value:null,confidence:0,source:null})
export const parsers=new Map(Object.keys(jurisdictions).map(code=>[code,{
  licence:s=> (code==='VIC'?/^\d{9}$/:/^[A-Z0-9]{5,12}$/).test(s) && /\d/.test(s),
  card:s=> (code==='VIC'?/^[A-Z0-9]{8}$/:/^[A-Z0-9]{5,14}$/).test(s)
}]))

// A unit and street number sometimes become a single OCR token. Separate
// them only when the numeric ink has a unique, word-sized internal gap.
function unitLine(text,words,frame){
  const match=text.match(/^(U|UNIT|FLAT|APT) (\d{2,7}) ([A-Z' -]+)$/)
  if(!match||!words?.[1]||!frame)return text
  const {x0,x1,y0,y1}=words[1].bbox,h=y1-y0
  const gaps=[]
  let gap=0
  for(let x=x0;x<x1;x++){
    let ink=0
    for(let y=y0;y<y1;y++)if(frame.data[4*(y*frame.width+x)]<175)ink++
    if(ink<=h*.05)gap++
    else if(gap){
      if(gap>=h*.07&&x-gap>x0)gaps.push({x,width:gap})
      gap=0
    }
  }
  const wide=gaps.filter(g=>g.width>=h*.3)
  if(gaps.length!==match[2].length-1||wide.length!==1)return text
  const split=gaps.indexOf(wide[0])+1
  return [match[1],match[2].slice(0,split),match[2].slice(split),match[3]].join(' ')
}

export function readLines(data,side,heading=false,frame){
  const lines=[]
  for(const block of data.blocks||[])for(const para of block.paragraphs)for(const l of para.lines){
    const text=unitLine(l.text.trim().toUpperCase().replace(/\s+/g,' '),l.words,frame)
    lines.push({text,confidence:l.confidence/100,source:side,bbox:l.bbox})
    // Scratches alongside the words can lower the entire line score. Require
    // an exact pair of adjacent, individually confident words in the band.
    if(heading)for(let i=1;i<l.words?.length;i++){
      const a=l.words[i-1],b=l.words[i]
      const pair=(a.text+' '+b.text).toUpperCase()
      if(!/^(?:DRIVER LICEN[CS]E|VICTORIA AUSTRALIA)$/.test(pair))continue
      const confidence=Math.min(a.confidence,b.confidence)/100
      if(confidence>=.8)lines.push({text:pair,confidence,source:side})
    }
  }
  return lines
}

function evidence(lines,parse) {
  const found=new Map()
  for(const l of lines) {
    if(!Number.isFinite(l.confidence)||l.confidence<.68)continue
    const value=parse(l.text)
    if(value && (!found.has(value)||found.get(value).confidence<l.confidence))
      found.set(value,{value,confidence:Math.min(.99,l.confidence),source:l.source})
  }
  return found.size===1?[...found.values()][0]:unknown()
}

const height=l=>l.bbox.y1-l.bbox.y0
const aligned=(a,b)=>Math.abs(a.bbox.x0-b.bbox.x0)<Math.max(height(a),height(b))*.9
const sameRow=(a,b)=>Math.abs(a.bbox.y1-b.bbox.y1)<Math.max(height(a),height(b))*.55
function below(a,b,number=false,street=false){
  const dy=b.bbox.y0-a.bbox.y1,h=Math.max(height(a),height(b))
  const right=number&&Math.abs(a.bbox.x1-b.bbox.x1)<h*.65
  return (aligned(a,b)||right)&&dy>=-h*.2&&dy<h*(street?2:1.1)&&height(b)>=height(a)*.6&&height(b)<=height(a)*2.2
}

// Older Victorian fronts have separate text columns. Pair adjacent baselines
// within a single sparse OCR pass, never by the order Tesseract returned them.
// Feed the resulting lines through the same validators and conflict checks.
export function vicColumns(lines){
  const body=lines.filter(l=>l.source==='front'&&l.bbox&&l.confidence>=.68)
  const out=[]
  function add(text,...parts){
    out.push({text,confidence:Math.min(...parts.map(l=>l.confidence)),source:'front'})
  }
  const isName=t=>/^[A-Z][A-Z' -]+$/.test(t)&&
    !/\b(?:VIC|VICTORIA|AUSTRALIA|DRIVER|LICENCE|NUMBER|NAME|SURNAME|BIRTH|TYPE|CLASS|EXPIRY|CONDITIONS|ADDRESS)\b/.test(t)
  for(const a of body){
    const label=a.text.replace(/[:.]$/,'').trim()
    for(const b of body){
      const number=/^(?:LICEN[CS]E|CARD) (?:NO|NUMBER|#)$/.test(label)
      if(!below(a,b,number,/\b[A-Z]{2,3} \d{4}$/.test(b.text)))continue
      if(number){
        add(label+': '+b.text,a,b)
        if(!/^LICEN[CS]E /.test(label)||!parsers.get('VIC').licence(b.text.replace(/\s/g,'')))continue
        // Given names and surname occupy the two baselines opposite the ID.
        const left=body.filter(l=>l.bbox.x1<a.bbox.x0&&isName(l.text))
        for(const first of left.filter(l=>sameRow(l,a)))
          for(const last of left.filter(l=>sameRow(l,b)&&below(first,l)))
            add('NAME: '+first.text+' '+last.text,first,last,a,b)
      }else if(/^(?:(?:LICENCE )?EXPIRY(?: DATE)?|DATE OF BIRTH|DOB|EXPIRES|BIRTH DATE)$/.test(label)){
        if(date(b.text))add(label+': '+b.text,a,b)
      }else if(/^(?:VEHICLE CLASS|LICENCE TYPE|CLASS)$/.test(label)){
        if(/^(?:CAR|RIDER|MOTORCYCLE|HEAVY VEHICLE|[A-Z]{1,2})(?:[, ]+[A-Z]{1,2})*$/.test(b.text))
          add(label+': '+b.text,a,b)
      }else if(/^CONDITIONS?$/.test(label)&&/^[A-Z](?:[, ]+[A-Z])*$/.test(b.text)){
        add(label+': '+b.text,a,b)
      }else if(/^(?:(?:U|UNIT|FLAT|APT) ?\d+[A-Z]? ?[\/ ] ?)?\d+[A-Z]?(?:[\/-]\d+[A-Z]?)? [A-Z' -]+$/.test(a.text)
        &&/\b(?:ST|STREET|RD|ROAD|AVE|AVENUE|LN|LANE|DR|DRIVE|CLOSE|CL|CT|COURT|CRES|CRESCENT|PL|PLACE|WAY|HWY|HIGHWAY|PDE|PARADE|TCE|TERRACE|BLVD|BOULEVARD|GR|GROVE|CIRCUIT|RISE|MEWS)$/.test(a.text)
        &&/^[A-Z' -]+ (?:NSW|VIC|WA|SA|ACT|NT|QLD|TAS) \d{4}$/.test(b.text)){
        add('ADDRESS: '+a.text+' '+b.text,a,b)
      }
    }
  }
  return out
}

// Worn VIC date panels can lose the word BIRTH. Require two independent
// scales to agree on both dates and the label positions. Flag for review.
export function vicDatePair(fine,other){
  function panel(lines,pattern,min){
    const front=lines.filter(l=>l.source==='front'&&l.bbox)
    const values=front.filter(l=>l.confidence>=.9&&date(l.text))
    if(values.length!==2)return
    const [expiry,birth]=values.sort((a,b)=>a.bbox.x0-b.bbox.x0)
    if(!sameRow(expiry,birth)||expiry.bbox.x1>=birth.bbox.x0)return
    if(!front.some(l=>l.confidence>=.8&&l.text==='LICENCE EXPIRY'&&below(l,expiry)))return
    if(!front.some(l=>l.confidence>=min&&pattern.test(l.text)&&below(l,birth)))return
    const end=date(expiry.text),start=date(birth.text)
    if(+start.slice(-4)>=+end.slice(-4))return
    return {start,end}
  }
  const a=panel(fine,/^DATE$/,.8),b=panel(other,/^DATE OF [A-Z]{1,5}$/,.45)
  if(!a||a.start!==b?.start||a.end!==b.end)return []
  return [{text:'DOB: '+a.start,confidence:.68,source:'front'}]
}

export function parseLicence(front,back=[],columns=[]) {
  const fields=Object.fromEntries(Object.keys(labels).map(k=>[k,unknown()]))
  fields.document_type=evidence(front,t=>/\bDRIVER(?:'S|S)? LICEN[CS]E\b/.test(t)?'driver_licence':null)
  if(!fields.document_type.value)return fields
  // A residential address does not establish the issuing state.
  const issuer=t=>{
    if(/ADDRESS|\b\d{4}\b/.test(t))return null
    const matches=Object.entries(jurisdictions).filter(([code,state])=>
      new RegExp('\\b('+state+'|'+code+')\\b').test(t))
    return matches.length===1?matches[0][0]:null
  }
  fields.jurisdiction=evidence(front,issuer)
  const rules=parsers.get(fields.jurisdiction.value)
  if(!rules)return fields
  if(fields.jurisdiction.value==='VIC')front=[...front,...columns]
  const reverseIssuer=evidence(back,issuer)
  const sides=reverseIssuer.value&&reverseIssuer.value!==fields.jurisdiction.value?front:[...front,...back]
  const labelled=(lines,re,clean=s=>s)=>evidence(lines,t=>{
    const m=t.match(re)
    return m?clean(m[1].trim()):null
  })
  const number=(value,check)=>{
    const v=value.replace(/\s/g,'')
    return check(v)?v:null
  }
  fields.licence_number=labelled(sides,/\bLICEN[CS]E (?:NUMBER|NO\.?|#)\s*:?\s*([A-Z0-9 ]+)$/,s=>number(s,rules.licence))
  fields.card_number=labelled(sides,/\bCARD (?:NUMBER|NO\.?|#)\s*:?\s*([A-Z0-9 ]+)$/,s=>number(s,rules.card))
  fields.name=labelled(front,/\b(?:FULL )?NAME\s*:?\s+([A-Z' -]+)$/,s=>s.includes(' ')?s:null)
  if(!fields.name.value) {
    const surname=labelled(front,/^SURNAME\s*:?\s+([A-Z' -]+)$/)
    const given=labelled(front,/^GIVEN NAMES?\s*:?\s+([A-Z' -]+)$/)
    if(surname.value&&given.value) fields.name={value:given.value+' '+surname.value,
      confidence:Math.min(surname.confidence,given.confidence),source:'front'}
  }
  fields.date_of_birth=labelled(front,/\b(?:DATE OF BIRTH|DOB|BIRTH DATE)\s*:?\s*(.+)$/,date)
  fields.expiry_date=labelled(front,/\b(?:EXPIRY(?: DATE)?|EXPIRES|VALID UNTIL)\s*:?\s*(.+)$/,date)
  const updated=sides.filter(l=>l.source==='back'&&/^(?:NEW |CHANGE OF )?ADDRESS\b/.test(l.text)&&
    !/\b(?:LABEL|NOTIFY|NOTIFIED|AFFIX)\b/.test(l.text))
  fields.address=labelled(updated.length?updated:front,/\bADDRESS\s*:?\s*(.+)$/,
    s=>/\b(?:NSW|VIC|WA|SA|ACT|NT|QLD|TAS) \d{4}$/.test(s)?s:null)
  fields.licence_type=labelled(sides,/^(?:VEHICLE CLASS|LICENCE TYPE|CLASS)\s*:?\s+([A-Z0-9, ]+)$/,
    s=>/\bCONDITIONS?\b/.test(s)?null:s)
  fields.conditions=labelled(sides,/^CONDITIONS?\s*:?\s+([A-Z0-9, ]+)$/,s=>/\bCARRY LICENCE\b/.test(s)?null:s)
  return fields
}
