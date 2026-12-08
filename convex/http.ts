import { httpRouter } from 'convex/server'
import { spectrum } from './models/texts/spectrum'
import { photon } from './models/texts/photon'
import { callRoutes } from './models/threads/calls'

const http = httpRouter()

// POST /spectrum/webhook, for the Spectrum SDK's inbound messages: iMessage, WhatsApp, Telegram.
spectrum.registerRoutes(http)

// POST /photon/webhook, for Photon's platform API: Telegram, and email arriving.
photon.registerRoutes(http)

// POST /call/turn, for a call turn from the browser: the clip in, the spoken reply streamed back.
http.route({ path: '/call/turn', method: 'POST', handler: callRoutes.callTurn })
http.route({
  path: '/call/turn',
  method: 'OPTIONS',
  handler: callRoutes.callTurnOptions,
})

export default http
