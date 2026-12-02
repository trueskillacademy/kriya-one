import { EventEmitter } from 'node:events';

// Launchpad events for the UI's SSE stream: {type:'agents'} (refetch the list), {type:'agent',id,status,step?},
// {type:'switch',agent,handoff?,speak?}, {type:'handoff',…}, {type:'image',…}.

export const bus = new EventEmitter();
bus.setMaxListeners(100);

export const emit = (e: Record<string, unknown>) => bus.emit('event', e);
