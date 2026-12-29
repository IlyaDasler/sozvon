'use strict';

const {createHash}=require('node:crypto');

const HEADERS_MS=25000;
const BODY_MS=25000;
const MAX_WAIT_MS=36000;
const DECODE_MS=4000;

function resourceDigest(url) {
  // Do not store signed URLs, query strings, headers or audio.
  const u=new URL(url);
  return createHash('sha256').update(u.origin+u.pathname).digest('hex');
}

// One observer per album document. The provider may load neighbouring tracks
// even while paused. A byte range is evidence of transport, never of playback.
// Keep the identities of outstanding initial ranges across picks, but reset
// the selection budget only on a user command, never on a background retry.
class AlbumTransfers {
  pending=new Map();
  deadline=0;

  select(track,now,retry,previousReset=null) {
    this.firstAt=null;
    this.duplicate=null;
    this.lastActivity=now;
    if (!retry) {
      // Only a new selection or confirmed playback retires a sent range's
      // reset. An automatic document restore carries the same selection.
      this.resetAt=previousReset;
      // Only a preload from the immediately preceding selection can
      // corroborate a duplicate. An older request can outlive an entire
      // intervening song. Keep observing it, but never let it force a reload.
      if (track) {
        this.preloadSince=this.selectedAt;
        this.selectedAt=now;
      }
      this.deadline=track ? now+MAX_WAIT_MS : 0;
    }
  }

  sent(request,range,transfer,pick,now) {
    const {id,url,resourceType,method}=request;
    const stream=method==='GET' && ['xhr','media'].includes(resourceType) &&
      /^https:\/\/(?:[a-z0-9-]+\.)*strm\.yandex\.(?:net|ru)\//i.test(url);
    if (stream && /^bytes=0-/i.test(range)) {
      if (transfer) transfer.initialSentAt=now;
      const digest=resourceDigest(url);
      let preload;
      for (const [key,item] of this.pending) {
        if (now-item.at>HEADERS_MS) this.pending.delete(key);
        else if (item.digest===digest && item.at>=(this.preloadSince ?? 0) && item.at<pick?.at && key!==id) preload=item;
      }
      if (this.pending.size>=32) this.pending.delete(this.pending.keys().next().value);
      const first={id,at:now,digest};
      this.pending.set(id,first);
      // The service has retried the same start itself. The older pair
      // no longer proves a stall, even if both requests remain outstanding.
      // Only a fresh initial range after a pre-header reset gets its own
      // header clock. Earlier preloads and continuations keep the old one.
      if (transfer && this.hadReset && transfer.at>=this.resetAt) transfer.retryStart=true;
      if (transfer && this.duplicate?.first.digest===digest) this.duplicate=null;
      if (preload && transfer && this.firstAt==null && pick?.track===transfer.track)
        this.duplicate={first,preload};
    } else if (stream && transfer && this.duplicate && /^bytes=[1-9]\d*-/i.test(range) &&
               resourceDigest(url)===this.duplicate.first.digest) {
      transfer.continuation=this.duplicate;
    }
    if (transfer) {
      this.lastActivity=now;
      transfer.sent=true;
      this.firstAt ??= transfer.at;
    }
  }

  response(request,transfer,now,completed=false) {
    if (transfer?.sent) this.lastActivity=now;
    this.pending.delete(request.id);
    if (completed && this.duplicate && transfer?.continuation===this.duplicate)
      this.duplicate.completedAt=now;
    if (transfer?.sent && !transfer.headers && request.error==='net::ERR_CONNECTION_RESET')
      this.resetAt=now;
  }

  get hadReset() { return this.resetAt!=null; }

  phaseAge(r,now) {
    // Keep reporting the delay from the first request, even during a retry.
    return now-(r.sent && !r.headers ? this.firstAt ?? r.at : r.at);
  }

  active(r,now) {
    if (r.headers) return now-r.at<BODY_MS;
    return (r.retryStart ? now-r.at : this.phaseAge(r,now))<HEADERS_MS;
  }

  retainActive(requests,track,now) {
    for (const [id,r] of requests) {
      if (!r.sent || r.track!==track || !this.active(r,now))
        requests.delete(id);
    }
  }

  // A slow clock also covers a stalled body, a pending decoder and a
  // continuation. Only an unanswered initial range can offer an early retry.
  manualRetry(player,now) {
    if (!this.inFlight(player,now) || now-this.lastActivity<DECODE_MS ||
        player.lastRangeResponse && now-player.lastRangeResponse<DECODE_MS) return false;
    let stalled=false;
    for (const r of player.streamRequests.values()) {
      if (r.track!==player.requestedTrack) continue;
      if (now-r.at<DECODE_MS || r.headers && this.active(r,now)) return false;
      if (r.initialSentAt!=null && !r.headers && now-r.initialSentAt>=DECODE_MS && this.active(r,now)) stalled=true;
    }
    return stalled;
  }

  inFlight(player,now) {
    const {requestedTrack,streamRequests,lastRangeResponse}=player;
    if (!requestedTrack || now>=this.deadline) return false;
    if (this.duplicate && !player.playing && !player.nativePlaying) {
      const {first,preload,completedAt}=this.duplicate;
      // A completed continuation of this same resource may be decoding
      // even while its initial ranges remain open. A neighbour cannot
      // extend that window.
      if (completedAt!=null && now-completedAt<DECODE_MS) return true;
      // Two unanswered identical starts straddling a click, plus evidence
      // that another request has already succeeded or reset. Do not interrupt
      // an active response or a decoder just because its UI still says zero.
      if (now-first.at>=2200 && now-preload.at>=4000 &&
          (lastRangeResponse>first.at || this.resetAt>first.at) &&
          this.pending.get(preload.id)===preload && this.pending.get(first.id)===first &&
          ![...streamRequests.values()].some(r=>r.headers)) return false;
    }
    if (lastRangeResponse && now-lastRangeResponse<DECODE_MS) return true;
    for (const r of streamRequests.values()) {
      if (r.track!==requestedTrack) continue;
      if (this.active(r,now)) return true;
    }
    return false;
  }
}

module.exports={AlbumTransfers};
