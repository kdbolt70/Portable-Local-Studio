const key = url => "pepper.pdf:" + url;
export const labelLimit = 100;

export function readBookmarks(url,count) {
  const valid = page => Number.isInteger(page) && page>=1 && page<=count;
  try {
    const saved = JSON.parse(localStorage.getItem(key(url)));
    const marks = new Map();
    if (Array.isArray(saved?.marks)) {
      for (const row of saved.marks) {
        if (valid(row?.page) && typeof row.label==="string")
          marks.set(row.page,row.label.slice(0,labelLimit));
      }
    }
    return {marks,resume:valid(saved?.resume) ? saved.resume : null};
  } catch {
    return {marks:new Map(),resume:null,error:true};
  }
}

export function saveBookmarks(url,{marks,resume}) {
  try {
    if (!marks.size && !resume) localStorage.removeItem(key(url));
    else localStorage.setItem(key(url),JSON.stringify({
      resume,marks:Array.from(marks,([page,label])=>({page,label}))
    }));
    return true;
  } catch {
    return false;
  }
}
