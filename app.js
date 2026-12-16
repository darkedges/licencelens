import { camera, loadImage, loadOpenCV, outline, scalePoints } from './camera.js'
import { guide, warp, validQuad } from './vision.js'
import { parsers } from './parsers.js'
import { extract } from './api.js'

const $ = selector => document.querySelector(selector)
const all = selector => [...document.querySelectorAll(selector)]
const parser = parsers.get('AU_VIC')
const source = $('#source'), output = document.createElement('canvas')
const settings = $('dialog'), token = $('#token')
const keyName = 'licencelens.apiKey'
const images = {}
let cv, scanner, side = 'front', points, mode, request, flipped = false
const status = $('#status')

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
    ? 'Position your ' + parser.title + ' inside the frame.'
    : 'Flip your licence and position the back inside the frame.')
}

function start() {
  alertUser()
  $('#art').hidden = $('#idle').hidden = true
  $('#live').hidden = $('video').hidden = $('#overlay').hidden = status.hidden = false
  status.textContent = 'Opening camera…'
  $('#instructions').textContent = 'Keep the card flat and still for 1.5 seconds. Avoid glare.'
  scanner.start()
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
    gotFrame(await loadImage(file,cv,source))
  } catch {
    idle()
    alertUser('Cannot process that image. Try a clear JPEG or PNG.')
  } finally {
    status.hidden = true
    $('#upload').disabled = $('#start').disabled = $('#reset').disabled = false
  }
}

function gotFrame(corners) {
  points = corners || guide(source.width,source.height)
  if (corners) preview()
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
function preview() {
  try {
    warp(cv,source,points,output)
    if (flipped) {
      const ctx = output.getContext('2d')
      ctx.setTransform(-1,0,0,-1,output.width,output.height)
      ctx.drawImage(output,0,0)
    }
    $('#corrected').src = output.toDataURL('image/jpeg',.95)
    $('#accept span').textContent = side === 'front' && !images.back ? 'Continue to back' : 'Review photos'
    show('preview','Check the ' + side,'Make sure all four edges are visible and the text is clear.')
  } catch {
    adjust()
    alertUser('Unable to crop the licence. Adjust the corners or retake the photo.')
  }
}
$('#editCrop').onclick = adjust
$('#crop').onclick = preview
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
  $('#fields').replaceChildren()
  side = btn.dataset.side
  delete images[side]
  btn.previousElementSibling.removeAttribute('src')
  idle()
})

function readKey() {
  try { return sessionStorage.getItem(keyName) || '' }
  catch { return '' }
}
function keyStatus() {
  $('#saved').hidden = $('#forget').disabled = !readKey()
  $('#extract').innerHTML = '<svg><use href="#scan"/></svg>' + (readKey() ? 'Extract details' : 'Add API key to extract')
}
function openKey() {
  token.value = ''
  $('#storageError').textContent = ''
  settings.showModal()
}
function storeKey(value) {
  try {
    if (value) sessionStorage.setItem(keyName,value)
    else sessionStorage.removeItem(keyName)
    keyStatus()
    settings.close()
  } catch {
    $('#storageError').textContent = 'Session storage unavailable. Allow site storage to save your key.'
  }
}
$('#settings').onclick = openKey
$('#keyForm').onsubmit = e => {
  e.preventDefault()
  if (token.value.trim()) storeKey(token.value.trim())
  else $('#storageError').textContent = 'Enter an API key.'
}
settings.onclose = () => { token.value = '' }
$('#close').onclick = () => settings.close()
$('#forget').onclick = () => storeKey('')

function busy(value) {
  for (const el of all('[data-side], #settings, #extract')) el.disabled = value
  $('#cancel').hidden = !value
  if (value) $('#extract').innerHTML = '<span class="spinner"></span>Extracting details…'
  else keyStatus()
}
function cancel() {
  request?.abort()
  request = null
  busy(false)
}
$('#cancel').onclick = cancel
$('#extract').onclick = async () => {
  if (!readKey()) return openKey()
  alertUser()
  busy(true)
  const controller = new AbortController()
  request = controller
  const timeout = setTimeout(() => controller.abort(),120000)
  try {
    const values = await extract(parser,images,readKey(),controller.signal)
    if (controller === request) results(values)
  } catch (error) {
    if (controller === request) alertUser(controller.signal.aborted ? 'Request timed out. Please retry.' : error.message)
  } finally {
    clearTimeout(timeout)
    if (controller === request) { request = null; busy(false) }
  }
}

const form = $('#results')
function results(values) {
  $('#fields').replaceChildren()
  for (const [key,name] of Object.entries(parser.fields)) {
    const label = document.createElement('label')
    label.textContent = name
    const multi = ['address','confidence_notes'].includes(key)
    if (multi || key === 'conditions') label.className = 'wide'
    const input = document.createElement(multi ? 'textarea' : 'input')
    input.name = key
    input.spellcheck = false
    input.value = Array.isArray(values[key]) ? values[key].join(', ') : values[key]
    if (key === 'licence_number') input.inputMode = 'numeric'
    if (key === 'date_of_birth' || key === 'expiry_date') input.placeholder = 'DD/MM/YYYY'
    label.append(input,document.createElement('small'))
    $('#fields').append(label)
  }
  $('#feedback').textContent = ''
  $('#send').hidden = true
  form.hidden = false
  show('review','Review details','Compare each field with the photos and correct any errors.')
  validate()
}
function validate() {
  const values = parser.normalize(Object.fromEntries(new FormData(form)))
  const errors = parser.validate(values)
  for (const key of Object.keys(parser.fields)) {
    const field = form.elements.namedItem(key)
    field.setAttribute('aria-invalid',String(Boolean(errors[key])))
    field.nextElementSibling.textContent = errors[key] || ''
  }
  return Object.keys(errors).length ? null : values
}
form.oninput = () => { $('#feedback').textContent = ''; validate() }
form.onsubmit = async event => {
  event.preventDefault()
  const values = validate()
  if (!values) {
    $('#feedback').textContent = 'Check the highlighted fields.'
    return $('[aria-invalid=true]').focus()
  }
  try {
    await navigator.clipboard.writeText(JSON.stringify(values,null,2))
    $('#feedback').textContent = 'JSON copied to clipboard.'
  } catch {
    $('#feedback').textContent = 'Clipboard unavailable. Allow clipboard access over HTTPS and retry.'
  }
}

function reset() {
  scanner?.stop()
  cancel()
  delete images.front
  delete images.back
  all('#sides img').forEach(img => img.removeAttribute('src'))
  $('#fields').replaceChildren()
  side = 'front'
  idle()
}
$('#reset').onclick = reset
document.addEventListener('visibilitychange',() => {
  if (document.hidden && mode === 'capture' && !$('#live').hidden) { scanner.stop(); idle() }
})
window.addEventListener('pagehide',reset)

keyStatus()
loadOpenCV().then(runtime => {
  cv = runtime.cv
  scanner = camera(cv,$('video'),$('#overlay'),status,source,gotFrame,message => { idle(); alertUser(message) })
  status.hidden = true
  $('#start').disabled = $('#upload').disabled = false
}).catch(() => {
  status.hidden = true
  $('#reload').hidden = false
  alertUser('Could not load the OpenCV scanner. Check that WebAssembly is enabled, then reload.')
})
