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

export function readLines(data,side) {
  return (data.blocks||[]).flatMap(b=>b.paragraphs.flatMap(p=>p.lines.map(l=>({
    text:l.text.trim().toUpperCase().replace(/\s+/g,' '),
    confidence:l.confidence/100,source:side,bbox:l.bbox
  }))))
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
function below(a,b){
  const dy=b.bbox.y0-a.bbox.y1,h=Math.max(height(a),height(b))
  return aligned(a,b)&&dy>=-h*.2&&dy<h*1.1&&height(b)>=height(a)*.6&&height(b)<=height(a)*2.2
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
      if(!below(a,b))continue
      if(/^(?:LICEN[CS]E|CARD) (?:NO|NUMBER|#)$/.test(label)){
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
        &&/^[A-Z' -]+ (?:NSW|VIC|WA|SA|ACT|NT|QLD|TAS) \d{4}$/.test(b.text)){
        add('ADDRESS: '+a.text+' '+b.text,a,b)
      }
    }
  }
  return out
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
  const updated=sides.filter(l=>l.source==='back'&&/\b(?:NEW |CHANGE OF )?ADDRESS\b/.test(l.text))
  fields.address=labelled(updated.length?updated:front,/\bADDRESS\s*:?\s*(.+)$/,
    s=>/\b(?:NSW|VIC|WA|SA|ACT|NT|QLD|TAS) \d{4}$/.test(s)?s:null)
  fields.licence_type=labelled(sides,/^(?:VEHICLE CLASS|LICENCE TYPE|CLASS)\s*:?\s+([A-Z0-9, ]+)$/,
    s=>/\bCONDITIONS?\b/.test(s)?null:s)
  fields.conditions=labelled(sides,/^CONDITIONS?\s*:?\s+([A-Z0-9, ]+)$/)
  return fields
}
