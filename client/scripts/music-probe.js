'use strict';
function silentWav(seconds=30,probe=false) {
  const data=Buffer.alloc(44+8000*seconds,128);
  if(probe){
    // Repeatable broadband probe. Never send the signal to an output device.
    let seed=123;
    for(let i=44;i<data.length;i++){
      seed=(Math.imul(seed,1664525)+1013904223)>>>0;
      data[i]=96+(seed>>>26);
    }
  }
  data.fill(0,0,44);
  data.write('RIFF');data.writeUInt32LE(data.length-8,4);data.write('WAVEfmt ',8);
  data.writeUInt32LE(16,16);data.writeUInt16LE(1,20);data.writeUInt16LE(1,22);
  data.writeUInt32LE(8000,24);data.writeUInt32LE(8000,28);data.writeUInt16LE(1,32);
  data.writeUInt16LE(8,34);data.write('data',36);data.writeUInt32LE(data.length-44,40);
  return 'data:audio/wav;base64,'+data.toString('base64');
}
function fixture(service,viewer,source=silentWav()) {
  const rows=(viewer?[3,1,2]:[1,2,3]).map(id=>{
    const ref=service==='vk'?'class="audio_row" data-full-id="-10_'+id+'"':'data-testid="track"';
    const link=service==='vk'?'/audio-10_'+id+'_private':(service==='ya'?'/album/56':'')+'/track/'+id+'?private=yes';
    return '<li '+ref+'><a href="'+link+'">Song '+id+'</a><button aria-label="Play">'+id+'</button></li>';
  });
  return '<!doctype html><audio preload="auto" src="'+source+'"></audio><ul>'+rows.join('')+'</ul>'+
    '<script>const a=document.querySelector("audio");for(const b of document.querySelectorAll("button"))b.onclick=()=>{document.querySelector("[data-playing]")?.removeAttribute("data-playing");b.closest("li").dataset.playing="true";a.currentTime=0;a.play()};</script>';
}
module.exports={silentWav,fixture};
