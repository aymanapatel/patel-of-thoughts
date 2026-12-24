"""Normalize saved Ardia captures and preserve LinkedIn images locally.
Usage: python3 scripts/import-linkedin.py --capture-dir /private/tmp [--download]
Captures: linkedin-posts-live.json, linkedin-profile-main.txt,
linkedin-expanded-details.json, linkedin-details.json, linkedin-profile-images.json.
Only public profile content is emitted. Raw signed-in captures stay outside the repo.
"""
import argparse, concurrent.futures, datetime, hashlib, json, re, urllib.parse, urllib.request
from pathlib import Path
parser=argparse.ArgumentParser();parser.add_argument('--capture-dir',default='/private/tmp');parser.add_argument('--download',action='store_true');args=parser.parse_args()
root=Path(__file__).resolve().parent.parent;cap=Path(args.capture_dir);out=root/'src/data/linkedin';media=root/'public/images/linkedin';out.mkdir(parents=True,exist_ok=True);media.mkdir(parents=True,exist_ok=True)
load=lambda name:json.loads((cap/name).read_text())
raw=load('linkedin-posts-live.json');main=(cap/'linkedin-profile-main.txt').read_text();details=load('linkedin-details.json');expanded=load('linkedin-expanded-details.json')
images=load('linkedin-profile-images.json');jobs={};failures=[]
def image_ref(url,alt=''):
 key=hashlib.sha256(url.split('?')[0].encode()).hexdigest()[:18];suffix='.gif' if '.gif' in url else '.jpg';path=f'/images/linkedin/{key}{suffix}';jobs[path]=url
 return {'src':path,'alt':alt}
def section(name):return main.split('## '+name+'\n',1)[1].split('\n## ',1)[0].strip()
def clean(text):return re.sub(r'\n?… more\s*','\n',text).strip()
# Parse and match the existing media archive by content, retaining original permalinks.
old=[]
old_archive=root/'LinkedinSummary/Linkedin.md'
for part in re.split(r'\n## \d+\. ',old_archive.read_text() if old_archive.exists() else '')[1:]:
 title,body=part.split('\n',1);link=re.search(r'_Post link: (https://[^\s]+)',body)
 if link:
  content=re.split(r'!\[image\]',body)[0].strip();old.append({'text':content,'url':link[1],'date':title.strip()})
norm=lambda s: re.sub(r'[^\w]','',s.casefold())
posts=[]
for i,p in enumerate(raw['posts']):
 text=clean(p['text']);match=next((v for v in old if norm(v['text'])[:85] == norm(text)[:85]),None)
 source=match['url'] if match else next((l['url'] for l in p['links'] if '/feed/update/urn:li:activity:' in l['url'] or '/posts/ayman' in l['url']), 'https://www.linkedin.com/in/aymanapatel/recent-activity/all/')
 date=re.search(r'\n(\d+)(w|mo|yr|d|h)\s*•',p['raw']);label='Date unavailable'
 if date:
  unit={'w':'week','mo':'month','yr':'year','d':'day','h':'hour'}[date[2]];label=f'{date[1]} {unit}{"s" if date[1]!="1" else ""} before capture'
 if match:label=match['date']
 links=[]
 for l in p['links']:
  url=l['url'];title=l['text'].strip()
  if '/safety/go/' in url:url=urllib.parse.parse_qs(urllib.parse.urlparse(url).query).get('url',[url])[0]
  if not url.startswith('https://') or 'linkedin.com/' in url or not title or title.startswith('#'):continue
  if not any(v['url']==url for v in links):links.append({'url':url,'text':title[:160]})
 imgs=[]
 for im in p['images']:
  if not im['url'].startswith('https://media.licdn.com/') or 'company-logo' in im['url']:continue
  ref=image_ref(im['url'],im['alt'])
  if ref not in imgs:imgs.append(ref)
 activity=re.search(r'activity:(\d+)',source)
 posts.append({'id':f'post-{activity[1] if activity else hashlib.sha256(text.encode()).hexdigest()[:14]}','text':text,'quotedText':clean(p['quotedText']),'dateLabel':label,'sourceUrl':source,'images':imgs,'links':links,'video':p['video']})
about=section('About').split('Top skills')[0];about=clean(about)
profile={'name':main.split('## ')[1].split('\n')[0].strip(),'headline':main.split('He/Him\n')[1].split('\n')[0],'pronouns':'He/Him','location':main.split('He/Him\n')[1].split('\n')[1],'followers':re.search(r'([\d,]+) followers',main)[1],'connections':re.search(r'(500\+) connections',main)[1],'url':'https://www.linkedin.com/in/aymanapatel/','capturedAt':'9 December 2026','about':about,'topSkills':section('About').split('Top skills\n')[1].strip().split(' • '),'photo':image_ref(images[1]['url'])['src'],'cover':image_ref(images[0]['url'])['src']}
def org_image(name):
 for im in images+expanded['education']['images']:
  if name.casefold() in im.get('alt','').casefold() or name.replace(' ','_').casefold() in im['url'].casefold():return image_ref(im['url'])['src']
 return None
# Work descriptions are captured verbatim, without the signed-in account controls.
exp=section('Experience');role_lines=[line[2:] for line in exp.splitlines() if line.startswith('- ')]
profile['experience']=[]
for line in role_lines:
 m=re.match(r'(.+?) (?:Full-time )?((?:Feb|Jul) \d{4} - (?:Aug|Mar|Feb) \d{4}) · (.+? mos) (.*)',line)
 if m:profile['experience'].append({'title':m[1],'dates':m[2]+' · '+m[3],'description':clean(m[4]).split('…')[0]})
profile['mastercardLogo']=org_image('mastercard')
profile['internship']=clean(exp.split('Software Engineer Internship\n')[1].split('[ACM,')[0])
profile['acm']=clean(exp.split('Executive\n')[1])
# Expanded sections load the complete pagination before this normalization.
edu=expanded['education']['text'].split('Profile language')[0].split('Who your viewers')[0]
profile['education']=[]
for part in re.split(r'(?=Queen Mary University of London\n|Nebius Academy\n|National Institute of Technology Surat\n|International Indian School, Dammam\n)',edu):
 lines=[v.strip() for v in part.splitlines() if v.strip()]
 if not lines or lines[0] not in ['Queen Mary University of London','Nebius Academy','National Institute of Technology Surat','International Indian School, Dammam']:continue
 # Skip empty duplicate organization fragments caused by image alt text.
 if len(lines)<2:continue
 dates=lines[2] if len(lines)>2 and re.search(r'\d{4}',lines[2]) else ''
 desc='\n'.join(lines[3:] if dates else lines[2:]).split('Skills:')[0]
 profile['education'].append({'name':lines[0],'degree':lines[1],'dates':dates,'description':clean(desc),'logo':org_image(lines[0])})
skills_text=expanded['skills']['text'].split('Who your viewers')[0].split('Profile language')[0]
# Skill headings are read from DOM to avoid mixing endorsement and association text.
profile['skills']=expanded['skills'].get('skillNames',[])
if not profile['skills']:
 profile['skills']=list(dict.fromkeys(profile['topSkills']+[s for s in skills_text.splitlines() if s.strip() and s not in ['Skills','All','Industry Knowledge','Tools & Technologies'] and not re.search(r' at |endorsement|Show |Passed|University|Academy',s)]))
cert_text=expanded['certifications']['text'].split('Who your viewers')[0].split('Profile language')[0]
profile['certifications']=[]
lines=[s.strip() for s in cert_text.splitlines() if s.strip()]
for idx,line in enumerate(lines):
 if line.startswith('Issued '):
  profile['certifications'].append({'title':lines[idx-2],'issuer':lines[idx-1],'date':line})
profile['skills']=[s.strip() for s in profile['skills'] if s.strip() not in {c['title'] for c in profile['certifications']}]
recs=next(v['text'] for v in details if '/recommendations/' in v['url']).split('[Aside:')[0]
profile['recommendations']=[]
for m in re.finditer(r'([^\n]+)\n· 1st\n([^\n]+)\n([^\n]+)\nAll LinkedIn members\n(On|Off)\n(.*?)(?=\n[^\n]+\n· 1st\n|$)',recs,re.S):
 if m[4]!='On':continue
 name=m[1].replace(' [Verified]','');first=name.split()[0].lower();photo_file=root/f'public/people/{first}.jpeg'
 profile['recommendations'].append({'name':name,'headline':m[2],'context':m[3],'text':clean(m[5]),'photo':f'/people/{first}.jpeg' if photo_file.exists() else None})
def download(item):
 path,url=item;target=root/'public'/path.lstrip('/')
 if target.exists() and target.stat().st_size:return
 try:
  req=urllib.request.Request(url,headers={'User-Agent':'Mozilla/5.0'})
  with urllib.request.urlopen(req,timeout=40) as resp:
   if not resp.headers.get('Content-Type','').startswith('image/'):raise ValueError('Response is not an image')
   content=resp.read()
  target.write_bytes(content)
 except Exception as e:failures.append({'path':path,'error':str(e)})
if args.download:
 with concurrent.futures.ThreadPoolExecutor(max_workers=8) as pool:list(pool.map(download,jobs.items()))
missing=[{'path':path,'error':'Source image unavailable'} for path in jobs if not (root/'public'/path.lstrip('/')).exists()]
for post in posts:
 post['images']=[im for im in post['images'] if (root/'public'/im['src'].lstrip('/')).exists()]
destination_file=out/'link-destinations.json'
destinations=json.loads(destination_file.read_text()) if destination_file.exists() else {}
def expand_links(value):
 if isinstance(value,str):return re.sub(r'https?://lnkd\.in/[A-Za-z0-9_-]+',lambda match:destinations.get(match[0],match[0]),value)
 if isinstance(value,list):return [expand_links(item) for item in value]
 if isinstance(value,dict):return {key:expand_links(item) for key,item in value.items()}
 return value
posts=expand_links(posts)
for post in posts:
 unique_links=[]
 for link in post['links']:
  if not any(existing['url']==link['url'] for existing in unique_links):unique_links.append(link)
 post['links']=unique_links
for name,value in [('posts.json',posts),('profile.json',profile),('capture.json',{'source':profile['url'],'capturedAt':profile['capturedAt'],'posts':len(posts),'oldestLabel':posts[-1]['dateLabel'],'feedStoppedGrowing':raw.get('stable',0)>=5,'imageFiles':len(jobs)-len(missing),'imageFailures':failures or missing,'dateNote':'Relative dates are preserved as offsets from the capture date. Exact dates are retained where available in the existing archive.','sourceNote':'Posts without a captured permalink link to the profile activity feed.','videoNote':'Video posts link to LinkedIn for playback.'})]:
 (out/name).write_text(json.dumps(value,ensure_ascii=False,indent=2)+'\n')
print(json.dumps({'posts':len(posts),'education':len(profile['education']),'skills':len(profile['skills']),'certifications':len(profile['certifications']),'recommendations':len(profile['recommendations']),'images':len(jobs),'downloadFailures':failures},indent=2))
