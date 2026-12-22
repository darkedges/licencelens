import {camera,loadImage,outline,scalePoints} from './camera.js'
import {createEngine} from './engine.js'
import {guide,validQuad} from './vision.js'
import {labels,parsers} from './parsers.js'
import {recognise} from './ocr.js'
import {titleBand} from './normalise.js'

const $ = selector => document.querySelector(selector)
const all = selector => [...document.querySelectorAll(selector)]
const source = $('#source'), output = document.createElement('canvas')
const images = {}
let engine, version=0, scanner, side = 'front', points, mode, request, flipped = false
const status = $('#status')
// frameElement is null across origins. The host explicitly opts into the
// collection contract. Embedded assets ship with the host app.
const host=window.frameElement?.getAttribute('data-licence-collector')==='v1'?window.frameElement:null
if(host){
  $('header').hidden=true
  $('#results button[type=submit]').textContent='Use reviewed details'
}else if('serviceWorker' in navigator) {
  navigator.serviceWorker.register('./offline.js',{updateViaCache:'none'})
    .then(()=>navigator.serviceWorker.ready)
    .then(()=>{ $('.local').textContent='Offline ready' })
    .catch(()=>{ $('.local').textContent='On-device scanning' })
}

function alertUser(text = '') {
  $('#alert').textContent = text
  $('#alert').hidden = !text
}

function show(view, title, instructions) {
  mode = view
  const step = view === 'review' ? 2 : side === 'back' ? 1 : 0
  all('.steps li').forEach((li,i) => {
    if (step === i) li.setAttribute('aria-current','step')
    else li.removeAttribute('aria-current')
    li.classList.toggle('done', i < step)
    li.firstElementChild.innerHTML = i < step ? '<svg><use href="#check"/></svg>' : String(i+1)
  })
  for (const name of ['capture','adjust','preview','review']) $('#'+name).hidden = view !== name
  $('#heading').textContent = title
  $('#instructions').textContent = instructions
  $('#reset').hidden = !images.front && !images.back
  $('#privacy').hidden = view === 'review'
  alertUser()
  $('#heading').focus({preventScroll:true})
  window.scrollTo(0,0)
}

function clearFrame() {
  version++
  engine?.release()
  $('#corrected').removeAttribute('src')
  source.width = output.width = 0
  points = null
  flipped = false
}

function idle() {
  clearFrame()
  $('#sample').src = side === 'front' ? 'licence.svg' : 'back.svg'
  $('#art').hidden = $('#idle').hidden = false
  $('#live').hidden = $('video').hidden = $('#overlay').hidden = status.hidden = true
  show('capture','Scan ' + side + ' of licence',side === 'front'
    ? 'Position your Australian driver licence inside the frame.'
    : 'Flip your licence and position the back inside the frame.')
}

function start() {
  alertUser()
  $('#art').hidden = $('#idle').hidden = true
  $('#live').hidden = $('video').hidden = $('#overlay').hidden = status.hidden = false
  status.textContent = 'Opening camera…'
  $('#instructions').textContent = 'Keep the card flat and still for 1.5 seconds. Avoid glare.'
  scanner.start(side)
  $('#stage').scrollIntoView({block:'nearest'})
}

$('#start').onclick = start
$('#stop').onclick = () => { scanner.stop(); idle() }
$('#shutter').onclick = () => scanner.capture()
$('#reload').onclick = () => location.reload()
$('#upload').onclick = () => $('#file').click()
$('#file').onchange = async event => {
  const file = event.target.files[0]
  event.target.value = ''
  if (!file) return
  alertUser()
  status.hidden = false
  status.textContent = 'Processing photo…'
  $('#upload').disabled = $('#start').disabled = $('#reset').disabled = true
  try {
    const id=version
    const detected=await loadImage(file,engine,source,side)
    if(id===version) gotFrame(detected)
  } catch {
    idle()
    alertUser('Cannot process that image. Try a clear JPEG or PNG.')
  } finally {
    status.hidden = true
    $('#upload').disabled = $('#start').disabled = $('#reset').disabled = false
  }
}

function gotFrame(corners,prepared) {
  points = corners || guide(source.width,source.height)
  if (corners) preview(prepared)
  else adjust()
}

const editor = $('#editor')
const mask = document.createElement('canvas')
mask.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;pointer-events:none'
editor.append(mask)
const handles = ['top left','top right','bottom right','bottom left'].map((name,i) => {
  const handle = document.createElement('button')
  handle.className = 'handle'
  handle.setAttribute('aria-label','Move ' + name + ' corner')
  const move = (x,y) => {
    const next = points.slice()
    next[i] = {x:Math.max(0,Math.min(source.width-1,x)), y:Math.max(0,Math.min(source.height-1,y))}
    if (validQuad(next)) {
      points = next
      drawHandles()
    }
  }
  handle.onpointerdown = e => handle.setPointerCapture(e.pointerId)
  handle.onpointermove = e => {
    if (!handle.hasPointerCapture(e.pointerId)) return
    const rect = source.getBoundingClientRect()
    move((e.clientX-rect.left)*source.width/rect.width,(e.clientY-rect.top)*source.height/rect.height)
  }
  handle.onkeydown = e => {
    const delta = {ArrowUp:[0,-1],ArrowDown:[0,1],ArrowLeft:[-1,0],ArrowRight:[1,0]}[e.key]
    if (!delta) return
    e.preventDefault()
    const step = e.shiftKey ? 10 : 1
    move(points[i].x+step*delta[0],points[i].y+step*delta[1])
  }
  editor.append(handle)
  return handle
})

function drawHandles() {
  handles.forEach((el,i) => {
    el.style.left = 100 * points[i].x/source.width + '%'
    el.style.top = 100 * points[i].y/source.height + '%'
  })
  outline(mask,scalePoints(points,source,mask),'#ffbd44')
}
function adjust() {
  show('adjust','Align the corners','Drag each dot to a corner of the licence, then apply the crop.')
  mask.width = 800
  mask.height = Math.round(800 * source.height/source.width)
  editor.style.width = 'min(100% - 20px,' + (52 * source.width/source.height) + 'vh)'
  editor.style.marginInline = 'auto'
  drawHandles()
}
async function preview(prepared) {
  const id=++version
  const controls=all("#preview button,#adjust button")
  controls.forEach(b=>b.disabled=true)
  try {
    const image=prepared??await engine.warp(source,points)
    if(id!==version)return
    output.width=image.width
    output.height=image.height
    output.getContext('2d').putImageData(new ImageData(image.data,image.width,image.height),0,0)
    if (flipped !== (side==='front' && !!titleBand(image)?.inverted)) {
      const ctx = output.getContext('2d')
      ctx.setTransform(-1,0,0,-1,output.width,output.height)
      ctx.drawImage(output,0,0)
    }
    $('#corrected').src = output.toDataURL('image/png')
    $('#accept span').textContent = side === 'front' && !images.back ? 'Continue to back' : 'Review photos'
    show('preview','Check the ' + side,side==='front'&&!images.back
      ? 'Check the crop and orientation. Text recognition runs after you add the back.'
      : 'Make sure all four edges are visible and the text is clear.')
  } catch {
    if(id!==version)return
    adjust()
    alertUser('Unable to crop the licence. Adjust the corners or retake the photo.')
  } finally {controls.forEach(b=>b.disabled=false)}
}
$('#editCrop').onclick = adjust
$('#crop').onclick = () => preview()
$('#rotate').onclick = () => { flipped = !flipped; preview() }
all('.retake').forEach(btn => btn.onclick = idle)
$('#accept').onclick = () => {
  images[side] = $('#corrected').src
  clearFrame()
  if (!images.back) { side = 'back'; idle() }
  else review()
}
function review() {
  all('#sides img').forEach((img,i) => img.src = images[i ? 'back':'front'])
  $('#results').hidden = true
  $('#send').hidden = false
  show('review','Review both sides','Check that the licence details are readable on both photos.')
}
all('[data-side]').forEach(btn => btn.onclick = () => {
  clearResults()
  side = btn.dataset.side
  delete images[side]
  btn.previousElementSibling.removeAttribute('src')
  idle()
})


function busy(value) {
  for(const el of all('[data-side], #extract')) el.disabled=value
  $('#cancel').hidden=!value
  if(!value) $('#extract').textContent='Extract details'
}
function cancel(){
  request?.abort()
  request=null
  busy(false)
}
$('#cancel').onclick=cancel
$('#extract').onclick=async ()=>{
  alertUser()
  busy(true)
  const controller=new AbortController()
  request=controller
  const timer=setTimeout(()=>controller.abort(),120000)
  try{
    const fields=await recognise(images,engine,controller.signal,text=>$('#extract').textContent=text)
    if(controller===request) results(fields)
  }catch{
    if(controller===request)alertUser(controller.signal.aborted?'Recognition timed out. Please retry.':'Local OCR could not run. Check that all scanner files are available.')
  }finally{
    clearTimeout(timer)
    if(controller===request){request=null;busy(false)}
  }
}
const form=$('#results')
function clearResults(){
  $('#fields').replaceChildren()
  $('#json').replaceChildren()
  $('#json').hidden=true
  form.onsubmit=null
}
function results(fields){
  clearResults()
  for(const [key,name] of Object.entries(labels)){
    const label=document.createElement('label')
    label.textContent=name
    if(key==='address'||key==='name') label.className='wide'
    const input=document.createElement(key==='address'?'textarea':'input')
    const note=document.createElement('small')
    const field=fields[key]
    input.name=key
    input.autocomplete='off'
    input.spellcheck=false
    input.value=field.value??''
    input.placeholder='Unknown'
    function update(){
      const value=input.value.trim()||null
      const edited=value!==field.value
      note.textContent=edited?'Edited':value?Math.round(field.confidence*100)+'% OCR · '+field.source:'Check the original'
      if(!edited&&value&&field.confidence<.75)note.textContent+=' · Check the original'
      input.setAttribute('aria-invalid',String(!value))
      $('#json').hidden=true
      $('#json').replaceChildren()
    }
    input.oninput=update
    update()
    label.append(input,note)
    $('#fields').append(label)
  }
  form.onsubmit=e=>{
    e.preventDefault()
    const values=Object.fromEntries(new FormData(form))
    const report={}
    for(const [key,item] of Object.entries(fields)){
      const value=values[key].trim()||null
      report[key]=value===item.value?item:{value,source:'manual',confidence:null}
    }
    if(host){
      if(fields.document_type.value!=='driver_licence'||report.document_type.value!=='driver_licence'){
        alertUser('Retake the front with the driver licence heading clearly visible.')
        return
      }
      const rules=parsers.get(report.jurisdiction.value)
      if(!rules||!rules.licence((report.licence_number.value||'').replace(/\s/g,''))){
        alertUser('Check the issuing state abbreviation and licence number against the card.')
        return
      }
      // Deliver only the reviewed fields on the specific same-origin element.
      // No images, global messages, storage or return URL.
      host.dispatchEvent(new CustomEvent('licence-reviewed',{detail:report}))
      reset()
      return
    }
    $('#json').textContent=JSON.stringify(report,null,2)
    $('#json').hidden=false
  }
  $('#send').hidden=true
  form.hidden=false
  show('review','Review details',host
    ? 'Check each field against your card. Only the reviewed details will return to the app.'
    : 'Check every field. Scores are OCR estimates. Unknown fields are left blank.')
  if(!fields.document_type.value||!fields.jurisdiction.value)
    alertUser('Could not identify an Australian driver licence. Check orientation, focus and glare.')
}

function reset() {
  scanner?.stop()
  cancel()
  delete images.front
  delete images.back
  all('#sides img').forEach(img => img.removeAttribute('src'))
  clearResults()
  side = 'front'
  idle()
}
$('#reset').onclick = reset
document.addEventListener('visibilitychange',() => {
  if (document.hidden && mode === 'capture' && !$('#live').hidden) { scanner.stop(); idle() }
})
window.addEventListener('pagehide',reset)

createEngine().then(runtime => {
  engine = runtime
  if(!engine.verifier)alertUser('The local licence model is unavailable. Use Capture now and check the crop manually.')
  scanner = camera(engine,$('video'),$('#overlay'),status,source,gotFrame,message => { idle(); alertUser(message) })
  status.hidden = true
  $('#start').disabled = $('#upload').disabled = false
}).catch(() => {
  status.hidden = true
  $('#reload').hidden = false
  alertUser('Could not load the OpenCV scanner. Check that WebAssembly is enabled, then reload.')
})
