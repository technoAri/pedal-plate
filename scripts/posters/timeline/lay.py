import re,math,json
# cap = Santa-cap overlay for the Christmas logo (hidden in the timeline); dont_icons = drink-drive, speed, loudspeaker, camera
_I=json.load(open('icons.json')); cap=_I['cap']; inner=_I['dont_icons']
def sign(i,sz=66,bg='#fff'): return f'<span class="sg" style="width:{sz}px;height:{sz}px;background:{bg}"><svg viewBox="0 0 64 64" width="{sz-8}" height="{sz-8}">{inner[i]}</svg></span>'
nv='<svg viewBox="0 0 20 20" class="mk"><rect x="1.25" y="1.25" width="17.5" height="17.5" rx="3" fill="#fff" stroke="#7A4D15" stroke-width="2.5"/><path d="M10 5.6 15 13.9H5Z" fill="#7A4D15"/></svg>'
veg='<svg viewBox="0 0 20 20" class="mk"><rect x="1.25" y="1.25" width="17.5" height="17.5" rx="3" fill="#fff" stroke="#3F7D4A" stroke-width="2.5"/><circle cx="10" cy="10" r="4" fill="#3F7D4A"/></svg>'
def rays(cx,cy,r1,r2,n,col,w):
    return ''.join(f'<line x1="{cx+math.cos(2*math.pi*i/n)*r1:.1f}" y1="{cy+math.sin(2*math.pi*i/n)*r1:.1f}" x2="{cx+math.cos(2*math.pi*i/n)*r2:.1f}" y2="{cy+math.sin(2*math.pi*i/n)*r2:.1f}" stroke="{col}" stroke-width="{w}" stroke-linecap="round"/>' for i in range(n))
def SUN(cx,cy,s,col='#FBF6EC'): return f'<circle cx="{cx}" cy="{cy}" r="{s*.36}" fill="{col}"/>'+rays(cx,cy,s*.52,s*.72,12,col,max(2,s/14))
def MOON(cx,cy,s,col='#E3AD57',bg='#2B2620'): return f'<circle cx="{cx}" cy="{cy}" r="{s*.5}" fill="{col}"/><circle cx="{cx+s*.22}" cy="{cy-s*.16}" r="{s*.44}" fill="{bg}"/>'
def CART(x,y,s,col='#FBF6EC'):
    k=s/60
    return f'<g transform="translate({x},{y}) scale({k})" stroke="{col}" stroke-width="{3/k if k<1 else 3}" fill="none" stroke-linecap="round" stroke-linejoin="round"><path d="M8 22a22 12 0 0 1 44 0z" fill="{col}" stroke="none"/><path d="M30 22v10"/><rect x="12" y="32" width="38" height="18" rx="3"/><circle cx="18" cy="56" r="6"/><circle cx="46" cy="56" r="6"/></g>'
def FW(cx,cy,s): return rays(cx,cy,s*.2,s*.5,14,'#96601A',max(2,s/26))+rays(cx,cy,s*.1,s*.28,10,'#E3AD57',max(2,s/34))
def badge(ok,sz=36): 
    c='#96601A' if ok else '#C0392B'
    p='<path d="M5 12.5l4.5 4.5L19 7.5" stroke="#FBF6EC" stroke-width="3.4" fill="none" stroke-linecap="round" stroke-linejoin="round"/>' if ok else '<path d="M6 6l12 12M18 6 6 18" stroke="#FBF6EC" stroke-width="3.4" stroke-linecap="round"/>'
    return f'<i class="bdg" style="width:{sz}px;height:{sz}px;background:{c}"><svg viewBox="0 0 24 24" width="{sz*.55}" height="{sz*.55}">{p}</svg></i>'
def cal(x,y,w,rot,extra=''):
    h=w*1.04
    return f'<div class="cal" style="left:{x}px;top:{y}px;width:{w}px;height:{h}px;transform:rotate({rot}deg){extra}"><div class="rings"><i></i><i></i></div><div class="ch" style="font-size:{w*.093}px">DEC 2026</div><div class="cn" style="font-size:{w*.5}px">31</div><div class="cd" style="font-size:{w*.07}px">THURSDAY</div></div>'
HEAD=lambda dark=False: f'<div class="hd{" dk" if dark else ""}"><span class="lw"><img src="../../../images/logo.png">{cap}</span><b>Pedal <span>Plate</span></b></div>'
TG=lambda dark=False: f'<div class="tg{" dk" if dark else ""}">Home Food. <span>On The Move.</span></div>'
FT='<div class="ft"><div class="a">+91 76991 49899<span>·</span>+91 93305 34430</div><div class="b">Call / WhatsApp<i>·</i><em>www.pedalplate.in</em><i>·</i>@pedalplate.in<i>·</i><img src="../../../images/brand/fssai-wordmark.png">Reg. No. 22826159000575</div></div>'
BB='বছরের শেষ <span>দুপুর</span>'; EN='One Last <span>2026</span> Bite, <span>NYE Lunchbox</span>'
def dish(img,mark,name,price,ph=120):
    return f'<div class="ds"><div class="ph" style="width:{ph}px;height:{ph}px;background-image:url({img})"></div><div><div class="nm">{mark}{name}</div><div class="pr">{price}</div></div></div>'
D1=lambda ph=120: dish('../assets/pc.jpg',nv,'Basanti Polao +<br>Chicken Kosha','₹80<small> / ₹50</small>',ph)
D2=lambda ph=120: dish('../assets/kh.jpg',veg,'Dal Khichdi +<br>Aloo Dum','₹55',ph)
CSS='''body{width:1080px;height:1350px;margin:0;overflow:hidden;position:relative;background:#FBF6EC;font-family:P;color:#2B2620}*{box-sizing:border-box}
.lw{position:relative;display:inline-block;line-height:0}.lw .cap{position:absolute;width:74%;left:30%;top:-40%;transform:rotate(16deg);filter:drop-shadow(0 4px 6px rgba(40,20,0,.35))}
.hd{position:absolute;left:64px;top:50px;display:flex;align-items:center;gap:14px;z-index:5}.hd img{width:66px;height:66px;border-radius:50%;background:#fff;box-shadow:0 6px 14px -8px rgba(40,20,0,.4)}.hd b{font-weight:800;font-size:26px;color:#1B3E1E}.hd b span{color:#96601A}
.tg{position:absolute;right:64px;top:74px;font-weight:600;font-size:17px;z-index:5}.tg span{color:#96601A}.tg.dk{color:#FBF6EC}.tg.dk span{color:#E3AD57}
.bb{font-family:H;font-weight:700;line-height:1.05}.bb span{color:#96601A}.en{font-weight:700;white-space:nowrap}.en span{color:#96601A}
.cal{position:absolute;background:#fff;border-radius:16px;box-shadow:0 22px 36px -18px rgba(40,20,0,.5);z-index:3}
.cal .ch{background:#96601A;color:#FBF6EC;text-align:center;font-weight:700;letter-spacing:.3em;padding:.6em 0 .5em;border-radius:16px 16px 0 0}
.cal .cn{text-align:center;font-weight:800;line-height:1.05;letter-spacing:-.03em}.cal .cd{text-align:center;font-weight:600;letter-spacing:.32em;color:#96601A}
.cal .rings{position:absolute;left:20%;right:20%;top:-11px;display:flex;justify-content:space-between}.cal .rings i{width:12px;height:28px;border-radius:7px;background:#2B2620}
.bdg{position:absolute;border-radius:50%;display:flex;align-items:center;justify-content:center;border:3px solid #FBF6EC}
.ds{display:flex;align-items:center;gap:18px}.ds .ph{flex:none;border-radius:50%;background-size:cover;background-position:center;border:5px solid #fff;box-shadow:0 16px 28px -16px rgba(40,20,0,.5)}
.ds .nm{display:flex;align-items:flex-start;gap:8px;font-weight:700;font-size:20px;line-height:1.2}.mk{width:19px;height:19px;flex:none;margin-top:3px}
.ds .pr{font-weight:800;font-size:42px;color:#96601A;line-height:1;margin-top:8px}.ds .pr small{font-size:22px;color:#7A4D15}
.sg{display:inline-flex;border-radius:50%;align-items:center;justify-content:center;box-shadow:0 6px 12px -8px rgba(60,35,10,.5)}
.lab{font-weight:600;font-size:15px;letter-spacing:.3em;color:#96601A;white-space:nowrap}.lab .bn{font-family:H;font-weight:700;font-size:19px;letter-spacing:0}
.ft{position:absolute;left:64px;right:64px;bottom:40px;border-top:1.5px solid #E0CDA8;padding-top:20px;text-align:center;z-index:5}
.ft .a{font-weight:800;font-size:29px}.ft .a span{color:#96601A;margin:0 10px}
.ft .b{display:flex;justify-content:center;align-items:center;gap:13px;margin-top:9px;font-weight:600;font-size:16.5px;color:#5b5146}.ft .b img{height:23px}.ft .b em{font-style:normal;color:#96601A;font-weight:800}.ft .b i{color:#C9B48F;font-style:normal}
.t{position:absolute;text-align:center}.t b{display:block;font-weight:800;font-size:21px;letter-spacing:.06em}.t span{display:block;font-weight:500;font-size:15px;color:#7A4D15;margin-top:2px}
'''
def page(css,body): return f'<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="../base.css"><style>{CSS}{css}</style></head><body>{body}</body></html>'
LAB='<span class="bn">নিরাপদে বর্ষবরণ</span> · CELEBRATE SAFELY'
def pin(x,y,sz,bg,inner,b=None,ring='#FBF6EC',rot=0):
    bd=badge(b,max(28,sz*.3)) if b is not None else ''
    return f'<div style="position:absolute;left:{x-sz/2}px;top:{y-sz/2}px;width:{sz}px;height:{sz}px;border-radius:50%;background:{bg};border:{max(4,sz/20):.0f}px solid {ring};box-shadow:0 14px 24px -12px rgba(0,0,0,.55);z-index:3;transform:rotate({rot}deg)"><svg viewBox="0 0 112 112" width="100%" height="100%">{inner}</svg>{bd}</div>'
SUNI=SUN(56,56,70); NITE=MOON(70,36,30)+CART(28,44,48); FWI=FW(56,56,100)
SIGNS=lambda sz=62,g=12: f'<div style="display:flex;gap:{g}px">'+''.join(sign(i,sz) for i in range(4))+'</div>'
CSS+='.bdg{right:-6px;bottom:-6px}'
