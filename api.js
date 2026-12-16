export function requestBody(parser, images) {
  return {
    model: 'gpt-6.3-astra',
    store: false,
    instructions: parser.instructions,
    input: [{ role:'user', content: ['front','back'].flatMap(side => [
      { type:'input_text', text: side + ' of licence' },
      { type:'input_image', image_url: images[side], detail:'high' }
    ]) }],
    text: { format: {
      type:'json_schema', name: parser.id + '_licence', strict:true, schema:parser.schema
    } }
  }
}

export async function extract(parser, images, key, signal) {
  let response
  try {
    response = await fetch('https://api.openai.com/v1/responses', {
      method:'POST', signal, redirect:'error', credentials:'omit',
      headers:{ Authorization:'Bearer ' + key, 'Content-Type':'application/json' },
      body:JSON.stringify(requestBody(parser,images))
    })
  } catch (err) {
    if (signal.aborted) throw err
    throw new Error('Could not reach OpenAI. Check your connection and retry.')
  }
  const body = await response.json().catch(() => null)
  if (!response.ok) {
    const messages = {
      400:'OpenAI rejected the request. Check model and image support.',
      401:'OpenAI rejected this key. Update your API key and try again.',
      403:'This key does not have permission to use this model.',
      404:'gpt-6.3-astra is unavailable for this account.',
      413:'Images too large. Retake both sides and try again.',
      429:body?.error?.code === 'insufficient_quota' ? 'OpenAI quota exhausted. Check billing.'
        : 'OpenAI rate limit reached. Wait a moment and retry.'
    }
    throw new Error(messages[response.status] || 'OpenAI request failed (' + response.status + '). Please retry.')
  }
  const parts = body?.output?.flatMap(item => item.content || []) || []
  if (parts.some(p => p.type === 'refusal')) throw new Error('OpenAI declined this extraction. Check both images.')
  if (body?.status !== 'completed') throw new Error('Extraction incomplete. Please retry.')
  try {
    const values = JSON.parse(parts.find(p => p.type === 'output_text').text)
    for (const [k,field] of Object.entries(parser.schema.properties)) {
      if (field.type === 'array' ? !Array.isArray(values[k]) || values[k].some(s => typeof s !== 'string')
        : typeof values[k] !== 'string') throw new Error()
    }
    return parser.normalize(values)
  } catch {
    throw new Error('Invalid structured response. Please retry.')
  }
}
