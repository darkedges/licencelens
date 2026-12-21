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

export function parseLicence(front,back=[]) {
  const fields=Object.fromEntries(Object.keys(labels).map(k=>[k,unknown()]))
  fields.document_type=evidence(front,t=>/\bDRIVER(?:'S|S)? LICEN[CS]E\b/.test(t)?'driver_licence':null)
  if(!fields.document_type.value)return fields
  // A residential address does not establish the issuing state.
  const issuer=t=>{
    if(/ADDRESS|\d{4}$/.test(t))return null
    const matches=Object.entries(jurisdictions).filter(([code,state])=>
      new RegExp('\\b('+state+'|'+code+')\\b').test(t))
    return matches.length===1?matches[0][0]:null
  }
  fields.jurisdiction=evidence(front,issuer)
  const rules=parsers.get(fields.jurisdiction.value)
  if(!rules)return fields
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
  fields.licence_type=labelled(sides,/^(?:VEHICLE CLASS|LICENCE TYPE|CLASS)\s*:?\s+([A-Z0-9, ]+)$/)
  fields.conditions=labelled(sides,/^CONDITIONS?\s*:?\s+([A-Z0-9, ]+)$/)
  return fields
}
