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
  history,
  transcript,
  conversation,
  dump,
  forgetLive,
  startPhone,
  phoneCall,
  setPhone,
  hangUpPhone,
  phoneState,
} = callLogApi
