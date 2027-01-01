import 'dotenv/config'
import { createApp } from './app'
import { assertAuthConfigured } from './lib/session'

assertAuthConfigured()

const port = Number(process.env.PORT ?? 3000)
createApp().listen(port, () => console.log(`Expensio API running on ${port}`))
