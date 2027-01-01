import { ApiError, GoogleGenAI, type GenerateContentParameters } from '@google/genai'
import { HttpError } from './http'

let client: GoogleGenAI | undefined

/** GEMINI_MODEL may list several, comma-separated. Each has its own free quota, so the next one takes over. */
const models = () => (process.env.GEMINI_MODEL ?? '').split(',').map(m => m.trim()).filter(Boolean)

const statusOf = (error: unknown) => (error instanceof ApiError ? error.status : 0)

export const generate = async (request: Omit<GenerateContentParameters, 'model'>) => {
  client ??= new GoogleGenAI({ apiKey: process.env.GOOGLE_GENERATIVE_AI_API_KEY! })
  const ask = (model: string) => client!.models.generateContent({
    ...request, model, config: { temperature: 0, ...request.config, abortSignal: AbortSignal.timeout(15_000) },
  })
  let limited: 'minute' | 'day' | null = null
  for (const model of models()) {
    try {
      // One more try for a busy model. Never for a used-up quota: that only burns more of it.
      return await ask(model).catch(e => (statusOf(e) === 429 ? Promise.reject(e) : ask(model)))
    } catch (error) {
      if (statusOf(error) === 429) limited = /PerDay/i.test((error as Error).message) ? 'day' : limited ?? 'minute'
      console.error(`AI request failed (${model}, status ${statusOf(error) || 'none'})`, statusOf(error) === 429 ? '' : error)
    }
  }
  if (limited === 'minute') throw new HttpError(429, 'The AI is busy. Try again in a minute.')
  if (limited === 'day') throw new HttpError(429, "Today's free AI limit is used up.")
  throw new HttpError(502, 'The AI is not available right now.')
}
