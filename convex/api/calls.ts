import { callLogApi } from '../models/calls/functions'
import { callsApi } from '../models/threads/calls'

export const {
  post,
  forget,
  fillerFor,
  keepFiller,
  recordFiller,
  answer,
  startTurn,
  answerTurn,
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
  updateLive,
  live,
  forgetLive,
  startPhone,
  phoneCall,
  setPhone,
  hangUpPhone,
  phoneState,
} = callLogApi
