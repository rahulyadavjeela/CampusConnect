const API="/api";
let currentUser=null;
let authToken=null;

const $=id=>document.getElementById(id);

async function request(endpoint,options={}){
    const response=await fetch(API+endpoint,{
        ...options,
        headers:{
            "Content-Type":"application/json",
            ...(authToken?{Authorization:`Bearer ${authToken}`}:{})
        }
    });
    const data=await response.json();
    if(!response.ok)throw new Error(data.message||"Request failed");
    return data;
}

function message(text,success=false){
    $("authMessage").textContent=text;
    $("authMessage").style.color=success?"green":"red";
}

$("showRegister").onclick=()=>{
    $("loginForm").classList.add("hidden");
    $("registerForm").classList.remove("hidden");
    message("");
};

$("showLogin").onclick=()=>{
    $("registerForm").classList.add("hidden");
    $("loginForm").classList.remove("hidden");
    message("");
};

$("registerForm").onsubmit=async e=>{
    e.preventDefault();
    try{
        await request("/register",{
            method:"POST",
            body:JSON.stringify({
                name:$("regName").value,
                email:$("regEmail").value,
                password:$("regPassword").value
            })
        });
        $("registerForm").reset();
        $("registerForm").classList.add("hidden");
        $("loginForm").classList.remove("hidden");
        message("Account created. Please login.",true);
    }catch(error){message(error.message);}
};

$("loginForm").onsubmit=async e=>{
    e.preventDefault();
    try{
        const data=await request("/login",{
            method:"POST",
            body:JSON.stringify({
                email:$("email").value,
                password:$("password").value
            })
        });
        authToken=data.token;
        currentUser=data.user;
        showDashboard();
    }catch(error){message(error.message);}
};

function showDashboard(){
    $("login").classList.add("hidden");
    $("dashboard").classList.remove("hidden");
    $("welcomeText").textContent="Welcome, "+currentUser.name;
    $("adminPanel").classList.toggle("hidden",currentUser.role!=="admin");
    $("attendanceAdmin").classList.toggle("hidden",currentUser.role!=="admin");
    loadDashboard();
}

async function loadDashboard(){
    await Promise.all([loadNotices(),loadEvents(),loadAttendance()]);
    if(currentUser.role==="admin")loadStudents();
}

async function loadNotices(){
    const data=await request("/notices");
    $("noticeList").replaceChildren();
    if(!data.notices.length)$("noticeList").textContent="No notices published.";
    data.notices.forEach(n=>{
        const item=document.createElement("div");
        item.className="record";
        const title=document.createElement("strong");
        title.textContent=n.title;
        const content=document.createElement("p");
        content.textContent=n.content;
        item.append(title,content);
        if(currentUser.role==="admin"){
            const button=document.createElement("button");
            button.className="delete-button";
            button.textContent="Delete";
            button.onclick=()=>deleteNotice(n.id);
            item.append(button);
        }
        $("noticeList").append(item);
    });
}

async function loadEvents(){
    const data=await request("/events");
    $("eventList").replaceChildren();
    if(!data.events.length)$("eventList").textContent="No events available.";
    data.events.forEach(ev=>{
        const item=document.createElement("div");
        item.className="record";
        const title=document.createElement("strong");
        title.textContent=ev.title;
        const desc=document.createElement("p");
        desc.textContent=ev.description;
        const date=document.createElement("small");
        date.textContent=ev.event_date;
        item.append(title,desc,date);
        $("eventList").append(item);
    });
}

async function loadAttendance(){
    if(currentUser.role==="admin"){
        $("attendanceList").textContent="Select a student ID to retrieve attendance.";
        return;
    }
    const data=await request("/attendance");
    $("attendanceList").replaceChildren();
    if(!data.attendance.length)$("attendanceList").textContent="No attendance records yet.";
    data.attendance.forEach(a=>{
        const item=document.createElement("div");
        item.className="record";
        item.textContent=`${a.subject} | ${a.date} | ${a.status}`;
        $("attendanceList").append(item);
    });
}

async function loadStudents(){
    const data=await request("/students");
    $("studentList").replaceChildren();
    if(!data.students.length)$("studentList").textContent="No students registered.";
    data.students.forEach(s=>{
        const item=document.createElement("div");
        item.className="record";
        const name=document.createElement("strong");
        name.textContent=s.name;
        const email=document.createElement("small");
        email.textContent=`${s.email} | ID: ${s.id}`;
        const button=document.createElement("button");
        button.className="delete-button";
        button.textContent="Delete Student";
        button.onclick=()=>deleteStudent(s.id);
        item.append(name,email,button);
        $("studentList").append(item);
    });
}

$("noticeForm").onsubmit=async e=>{
    e.preventDefault();
    try{
        await request("/notices",{
            method:"POST",
            body:JSON.stringify({
                title:$("noticeTitle").value,
                content:$("noticeContent").value
            })
        });
        $("noticeForm").reset();
        await loadNotices();
        alert("Notice published successfully.");
    }catch(error){alert(error.message);}
};

$("eventForm").onsubmit=async e=>{
    e.preventDefault();
    try{
        await request("/events",{
            method:"POST",
            body:JSON.stringify({
                title:$("eventTitle").value,
                description:$("eventDescription").value,
                event_date:$("eventDate").value
            })
        });
        $("eventForm").reset();
        await loadEvents();
        alert("Event created successfully.");
    }catch(error){alert(error.message);}
};

$("attendanceForm").onsubmit=async e=>{
    e.preventDefault();
    try{
        await request("/attendance",{
            method:"POST",
            body:JSON.stringify({
                student_id:Number($("attendanceStudentId").value),
                subject:$("attendanceSubject").value,
                date:$("attendanceDate").value,
                status:$("attendanceStatus").value
            })
        });
        $("attendanceForm").reset();
        alert("Attendance recorded.");
    }catch(error){alert(error.message);}
};

async function deleteNotice(id){
    if(!confirm("Delete notice?"))return;
    try{await request(`/notices/${id}`,{method:"DELETE"});await loadNotices();}
    catch(error){alert(error.message);}
}

async function deleteStudent(id){
    if(!confirm("Delete student?"))return;
    try{await request(`/students/${id}`,{method:"DELETE"});await loadStudents();}
    catch(error){alert(error.message);}
}

$("logoutButton").onclick=()=>{
    authToken=null;
    currentUser=null;
    $("dashboard").classList.add("hidden");
    $("login").classList.remove("hidden");
    $("loginForm").reset();
    $("home").scrollIntoView({behavior:"smooth"});
};
