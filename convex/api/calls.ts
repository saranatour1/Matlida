import { callLogApi } from '../models/calls/functions'
import { callsApi } from '../models/threads/calls'

export const {
  post,
  forget,
  fillerFor,
  keepFiller,
  recordFiller,
  answer,
  beginTurn,
  heard,
  setTurn,
  isCurrent,
  turnFinished,
} = callsApi
export const {
  addLine,
  end,
  soundStarted,
  history,
  transcript,
  conversation,
  dump,
  latency,
  forgetLive,
  startPhone,
  phoneCall,
  setPhone,
  hangUpPhone,
  phoneState,
} = callLogApi
