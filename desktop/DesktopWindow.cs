using System;
using System.IO;
using System.Net.Http;
using System.Drawing;
using System.Diagnostics;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Forms;
using System.Web.Script.Serialization;
using Microsoft.Win32;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;
using System.Collections.Generic;
using System.Runtime.InteropServices;

public sealed class DesktopPreferences {
    // Connect is the persisted phone-sharing preference, including on older installations.
    public bool Connect=false, Internet=true, AutoReconnect=true, AutoUpdate=true;
    public string Source="";
    public bool RunAlerts=true;
    public bool KeepAwake=false;
    public string RunLanguage="en";
    public long NotificationCursor=0;
    public string[] NotificationSeen=new string[0];
    public object[] PendingRunAlerts=new object[0];
    // An active alias uses MaxValue. An unmuted alias suppresses older journal events until the next catch-up.
    public Dictionary<string,long> RunAlertMutes=new Dictionary<string,long>();
}
/** Cursor/queue logic is independent of a visible WebView and can be checked without showing notifications. */
public static class DesktopRunAlertBatch {
    static string Field(Dictionary<string,object> item,string name){object value;return item.TryGetValue(name,out value)?Convert.ToString(value):"";}
    static IEnumerable<string> ChatKeys(Dictionary<string,object> item){
        string provider=Field(item,"provider");
        if(provider!="claude"&&provider!="codex"&&provider!="copilot"&&provider!="gemini")yield break;
        foreach(string field in new[]{"sessionId","jobId"}){
            string id=Field(item,field);
            if(id!="")yield return provider+":"+field+":"+id;
        }
    }
    public static bool Suppressed(DesktopPreferences preferences,Dictionary<string,object> item){
        if(item==null)return true;
        if(preferences.RunAlertMutes==null||preferences.RunAlertMutes.Count==0)return false;
        long at;Int64.TryParse(Field(item,"at"),out at);
        foreach(string key in ChatKeys(item)){
            long until;if(preferences.RunAlertMutes.TryGetValue(key,out until)&&at<=until)return true;
        }
        return false;
    }
    public static void SetMuted(DesktopPreferences preferences,object raw,long now){
        var rows=raw as System.Collections.IList;
        if(rows==null)throw new ArgumentException("Invalid chat mute list.");
        var keys=new HashSet<string>();
        foreach(object row in rows){
            var chat=row as Dictionary<string,object>;
            if(chat==null)throw new ArgumentException("Invalid chat mute.");
            foreach(string key in ChatKeys(chat))keys.Add(key);
        }
        var changes=preferences.RunAlertMutes??new Dictionary<string,long>();
        foreach(string key in new List<string>(changes.Keys)){
            if(changes[key]==Int64.MaxValue&&!keys.Contains(key))changes[key]=Math.Max(now,preferences.NotificationCursor);
        }
        foreach(string key in keys)changes[key]=Int64.MaxValue;
        preferences.RunAlertMutes=changes;
        var pending=new List<object>(preferences.PendingRunAlerts??new object[0]);
        pending.RemoveAll(item=>Suppressed(preferences,item as Dictionary<string,object>));
        preferences.PendingRunAlerts=pending.ToArray();
    }
    public static bool Accept(DesktopPreferences preferences,Dictionary<string,object> body){
        if(body==null||!body.ContainsKey("events")||!body.ContainsKey("now"))return false;
        bool baseline=preferences.NotificationCursor==0;
        var seen=new HashSet<string>(preferences.NotificationSeen??new string[0]);
        var retained=new List<string>(preferences.NotificationSeen??new string[0]);
        var waiting=new List<object>(preferences.PendingRunAlerts??new object[0]);
        var events=body["events"] as System.Collections.IEnumerable;
        if(events==null)return false;
        foreach(object raw in events){
            var item=raw as Dictionary<string,object>;if(item==null)continue;
            string identity=Field(item,"id");if(identity==""||!seen.Add(identity))continue;retained.Add(identity);
            if(!baseline&&!Suppressed(preferences,item)&&Regex.IsMatch(Field(item,"provider"),@"^(claude|codex|copilot|gemini)$")&&Regex.IsMatch(Field(item,"status"),@"^(done|error|stopped|needs_input)$"))waiting.Add(item);
        }
        preferences.NotificationCursor=Convert.ToInt64(body["now"]);
        if(preferences.RunAlertMutes!=null)foreach(string key in new List<string>(preferences.RunAlertMutes.Keys))
            if(preferences.RunAlertMutes[key]<preferences.NotificationCursor-120000)preferences.RunAlertMutes.Remove(key);
        if(retained.Count>1000)retained.RemoveRange(0,retained.Count-1000);
        if(waiting.Count>100)waiting.RemoveRange(0,waiting.Count-100);
        preferences.NotificationSeen=retained.ToArray();preferences.PendingRunAlerts=waiting.ToArray();return true;
    }
}
public static class DesktopProjectFolder {
    static string LocalPath(string value){
        if(String.IsNullOrEmpty(value)||value.Length>8192||!Regex.IsMatch(value,@"^[A-Za-z]:[\\/]"))
            throw new ArgumentException("Choose an absolute local project folder.");
        string normalized=value.Replace('/','\\');
        string tail=normalized.Substring(3).TrimEnd('\\');
        if(tail.Length>0){
            foreach(string part in tail.Split('\\')){
                if(part.Length==0||part.EndsWith(".")||part.EndsWith(" ")||part.IndexOfAny(Path.GetInvalidFileNameChars())>=0||
                    Regex.IsMatch(part,@"^(?:CON|PRN|AUX|NUL|COM[1-9¹²³]|LPT[1-9¹²³])(?:\.|$)",RegexOptions.IgnoreCase|RegexOptions.CultureInvariant))
                    throw new ArgumentException("Invalid local folder path.");
            }
        }
        return Path.GetFullPath(normalized.Substring(0,3)+tail);
    }
    public static string ScopedRead(string cwd,string path){
        string root=LocalPath(cwd),folder=LocalPath(path);
        if(!String.Equals(root,folder,StringComparison.OrdinalIgnoreCase)&&!folder.StartsWith(root.TrimEnd('\\')+"\\",StringComparison.OrdinalIgnoreCase))
            throw new ArgumentException("The folder is outside this project.");
        return "/files?cwd="+Uri.EscapeDataString(root)+"&path="+Uri.EscapeDataString(folder);
    }
    // /files returns the real directory after resolving and checking both the host roots and the conversation cwd.
    public static ProcessStartInfo Explorer(string verified){
        string folder=LocalPath(verified);
        string drive=Path.GetPathRoot(folder);
        if(new DriveInfo(drive).DriveType==DriveType.Network)throw new IOException("Select a local folder.");
        if(!Directory.Exists(folder))throw new DirectoryNotFoundException("The project folder no longer exists.");
        for(var directory=new DirectoryInfo(folder);directory!=null;directory=directory.Parent)
            if((directory.Attributes&FileAttributes.ReparsePoint)!=0)throw new IOException("The project folder has been redirected.");
        // A bare drive root has no spaces. Quoting a trailing backslash would escape the closing quote.
        string argument=folder.Length==3?folder:"\""+folder+"\"";
        return new ProcessStartInfo(Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Windows),"explorer.exe"),argument){UseShellExecute=false};
    }
}
public static class DesktopReadPolicy {
    public static bool AllowsMiroResource(string value,bool document){
        Uri uri;if(!Uri.TryCreate(value,UriKind.Absolute,out uri)||uri.Scheme!="https"||!String.IsNullOrEmpty(uri.UserInfo)||!uri.IsDefaultPort)return false;
        if(document)return uri.Host=="miro.com"&&uri.AbsolutePath.StartsWith("/app/live-embed/",StringComparison.Ordinal);
        string host=uri.Host;return host=="miro.com"||host.EndsWith(".miro.com",StringComparison.Ordinal)||host=="mirostatic.com"||host.EndsWith(".mirostatic.com",StringComparison.Ordinal)||host=="realtimeboard.com"||host.EndsWith(".realtimeboard.com",StringComparison.Ordinal);
    }
    public static bool AllowsWrite(string endpoint){
        if(String.IsNullOrEmpty(endpoint)||endpoint.Length>16384||endpoint.IndexOfAny(new[]{'\\','#','\r','\n'})>=0)return false;
        string path=endpoint.Split('?')[0];
        if(path=="/speech/install"||path=="/speech/synthesize")return true;
        if(path=="/task-text/improve"||path=="/task-text/plan")return true;
        // Local model start and stop, Import chats and the file sizes of a turn result (0.28.60+).
        if(path=="/local-models/start"||path=="/local-models/stop"||path=="/chat-library/import"||path=="/file-sizes")return true;
        const string uuid=@"[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}";
        if(Regex.IsMatch(path,@"^/jobs/"+uuid+"/messages/"+uuid+"/cancel$"))return true;
        if(Regex.IsMatch(path,@"^/task-chains(?:/[a-f0-9-]+/(?:stop|delete|delete-chats))?$"))return true;
        // Scheduled chats: create, edit or pause, run now, mark read and delete (0.28.65+).
        if(path=="/scheduled-tasks"||Regex.IsMatch(path,@"^/scheduled-tasks/"+uuid+"(?:/(?:run|read|delete))?$"))return true;
        if(path=="/chat-library/projects"||path=="/chat-library/bulk-delete"||Regex.IsMatch(path,@"^/sessions/[A-Za-z0-9_%.-]+/(manage|branch)$"))return true;
        if(Regex.IsMatch(path,@"^/(task-runs|task-runs/[a-f0-9-]+/(check|checks|approve|resume)|miro/(config|oauth/start|token|access|disconnect|items/update))$"))return true;
        return Regex.IsMatch(path,@"^/(custom-providers|custom-providers/remove|custom-providers/[a-f0-9-]+/chat|jobs|uploads|project-rules|project-board|project-board/mcp|project-board/view|project-board/create|project-board/delete|project-board/repair|project-board/restore|project-board/chat|engine-updates/claude|project-board/miro|project-board/image|board-snapshots/import|task-notifications/read|board-notifications/read|workspaces|workspaces/[a-f0-9-]+/(member|profile|invitation|delete)|boards|boards/[a-f0-9-]+|boards/[a-f0-9-]+/(tasks|settings|branch|delete|snapshot|attention)|boards/[a-f0-9-]+/tasks/[a-f0-9-]+/action)$")||Regex.IsMatch(path,@"^/jobs/[a-f0-9-]+/(messages|stop|approvals/[a-f0-9-]+)$");
    }
    public static bool Allows(string endpoint){
        if(String.IsNullOrEmpty(endpoint)||endpoint.Length>16384||endpoint.IndexOfAny(new[]{'\\','#','\r','\n'})>=0)return false;
        string path=endpoint.Split('?')[0];
        if(path=="/chat-library/projects"||path=="/chat-library/erasures"||path=="/speech/status")return true;
        if(path=="/local-models")return true;
        if(path=="/task-text/providers"||path=="/task-text/plan/providers")return true;
        if(Regex.IsMatch(path,@"^/task-chains(?:/[a-f0-9-]+)?$"))return true;
        if(path=="/scheduled-tasks")return true;
        if(Regex.IsMatch(path,@"^/(activity/events|task-runs(?:/[a-f0-9-]+(?:/(checks|result|board|review))?)?|miro/(status|items))$"))return true;
        return Regex.IsMatch(path,@"^/boards/[a-f0-9-]+$")||Regex.IsMatch(path,@"^/(custom-providers|custom-providers/[a-f0-9-]+/(models|history)|health|project-board|project-board/mcp|project-board/mcp/status|project-board/views|project-board/live|project-board/backups|project-board/chat|engine-updates/claude|project-board/image|repository-boards|repository-board|board-snapshots|pairing-role|devices|providers|provider-connections|projects|sessions|jobs|activity|task-notifications|board-notifications|workspaces|boards|codex/usage|claude/usage|claude/models|copilot/usage|updates/status|updates/latest|review|review/availability|message-attachment|project-artifact|document-projects|project-docs|project-rules|project-doc|files|file)$")||
            Regex.IsMatch(path,@"^/sessions/[A-Za-z0-9_%.-]+/(messages|subagents|generation|provider-events)$")||
            Regex.IsMatch(path,@"^/sessions/[A-Za-z0-9_%.-]+/subagents/[A-Za-z0-9_%.-]+/messages$")||
            Regex.IsMatch(path,@"^/jobs/[A-Za-z0-9_-]+(?:/provider-events)?$");
    }
}
/// <summary>A host or transport failure: preserve HTTP status without exposing transport exception text.</summary>
public sealed class DesktopBridgeFailure:Exception {
    public readonly string Code;
    public readonly int? Status;
    public DesktopBridgeFailure(string code,string message,int? status=null):base(message){Code=code;Status=status;}
}
public sealed class PocketDesktop:Form {
    [DllImport("user32.dll")] static extern void keybd_event(byte key,byte scan,uint flags,UIntPtr extra);
    [DllImport("dwmapi.dll")] static extern int DwmSetWindowAttribute(IntPtr window,int attribute,ref int value,int size);
    [DllImport("kernel32.dll")] static extern uint SetThreadExecutionState(uint flags);
    const uint ContinuousState=0x80000000,SystemRequired=0x00000001;
    readonly Dictionary<string,string> deviceStates=new Dictionary<string,string>();bool devicesLoaded,phoneOnline;DateTime nextDevicePoll=DateTime.MinValue;
    void WindowAttribute(int attribute,int value){try{DwmSetWindowAttribute(Handle,attribute,ref value,4);}catch(DllNotFoundException){}catch(EntryPointNotFoundException){}}
    void ApplyWindowTheme(bool dark,Color background,Color foreground,Color border){
        BackColor=background;web.DefaultBackgroundColor=background;
        WindowAttribute(20,dark?1:0);WindowAttribute(33,2);
        WindowAttribute(35,ColorTranslator.ToWin32(background));WindowAttribute(36,ColorTranslator.ToWin32(foreground));WindowAttribute(34,ColorTranslator.ToWin32(border));
    }
    static Color ThemeColor(Dictionary<string,object> message,string key){object value;if(!message.TryGetValue(key,out value)||!(value is string)||!Regex.IsMatch((string)value,@"^#[0-9a-fA-F]{6}$"))throw new InvalidOperationException("Invalid theme color");return ColorTranslator.FromHtml((string)value);}
    long lastRequestedUpdate=0;
    DateTime nextUpdate=DateTime.UtcNow.AddMinutes(1);Process updater;string updateState="idle",updateVersion="",updateTicket="";
    string AppVersion(){try{return (string)json.Deserialize<Dictionary<string,object>>(File.ReadAllText(Path.Combine(AppDomain.CurrentDomain.BaseDirectory,"desktop-version.json")))["version"];}catch{return "0.0.0";}}
    void StartUpdate(){
        if(preview||exiting||updater!=null&&!updater.HasExited)return;
        string script=Path.Combine(AppDomain.CurrentDomain.BaseDirectory,"desktop-update.ps1");
        if(!File.Exists(script)){updateState="error";return;}
        var info=new ProcessStartInfo("powershell.exe","-NoProfile -ExecutionPolicy Bypass -File \""+script+"\" -Storage \""+storage+"\" -CurrentExe \""+Application.ExecutablePath+"\" -Source \""+preferences.Source+"\" -ParentId "+Process.GetCurrentProcess().Id+" -Version "+AppVersion());
        info.UseShellExecute=false;info.CreateNoWindow=true;info.WindowStyle=ProcessWindowStyle.Hidden;
        if(updater!=null)updater.Dispose();updater=Process.Start(info);updateState="checking";nextUpdate=DateTime.UtcNow.AddHours(6);
    }
    async Task PollUpdate(){
        if(preferences.AutoUpdate&&online&&DateTime.UtcNow>=nextUpdate)StartUpdate();
        try{
            string file=Path.Combine(storage,"desktop-update","state.json");if(!File.Exists(file))return;
            var state=json.Deserialize<Dictionary<string,object>>(File.ReadAllText(file));
            updateState=(string)state["state"];updateVersion=(string)state["version"];updateTicket=(string)state["ticket"];
            // Download progress: the archive grows next to state.json while the updater writes it.
            updateSize=state.ContainsKey("size")?Convert.ToInt64(state["size"]):0;string archive=Path.Combine(storage,"desktop-update",(updateTicket??"")+".zip");updateReceived=updateState=="downloading"&&Regex.IsMatch(updateTicket??"",@"^[a-f0-9]{32}$")&&File.Exists(archive)?new FileInfo(archive).Length:0;
            if(updateState!="ready"||!online||hostBusy||changing||Convert.ToInt32(state["parentId"])!=Process.GetCurrentProcess().Id||!Regex.IsMatch(updateTicket??"",@"^[a-f0-9]{32}$")||updater==null||updater.HasExited)return;
            changing=true;
            try{
                // The server rechecks busy state atomically before accepting shutdown.
                await Request("runtime/stop",true);
                // The updated window starts in the tray; reopen it only if the user was looking at it.
                if(Visible)File.WriteAllText(Path.Combine(storage,"desktop-update","reopen.txt"),updateTicket);
                File.WriteAllText(Path.Combine(storage,"desktop-update","apply.txt"),updateTicket);
                exiting=true;timer.Stop();if(owner!=null){owner.Dispose();owner=null;}tray.Visible=false;Close();
            }finally{changing=false;}
        }catch{/* Keep the current application alive on failed or busy handoff. */}
    }
    const string RunKey=@"Software\Microsoft\Windows\CurrentVersion\Run",Origin="https://pocket-code.internal";
    readonly string storage,settingsFile;
    readonly JavaScriptSerializer json=new JavaScriptSerializer{MaxJsonLength=32*1024*1024};
    readonly HttpClient http=new HttpClient(new HttpClientHandler{AllowAutoRedirect=false,UseProxy=false}){Timeout=TimeSpan.FromSeconds(3)};
    readonly HttpClient reader=new HttpClient(new HttpClientHandler{AllowAutoRedirect=false,UseProxy=false}){Timeout=TimeSpan.FromSeconds(95)};
    readonly SemaphoreSlim reads=new SemaphoreSlim(16);
    readonly NotifyIcon tray=new NotifyIcon();
    readonly System.Windows.Forms.Timer timer=new System.Windows.Forms.Timer{Interval=4000};
    static readonly Color InitialBackground=Color.FromArgb(25,25,23);
    static WebView2 NewWebView(){return new WebView2{Dock=DockStyle.Fill,DefaultBackgroundColor=InitialBackground};}
    WebView2 web=NewWebView();
    readonly TaskCompletionSource<bool> initialized=new TaskCompletionSource<bool>();
    DesktopPreferences preferences;
    PocketCodeOwnedHost owner;
    bool polling,online,changing,exiting,webReady,hostBusy,tunnelOnline,activePhoneAccess,legacyPhoneAccess;
    bool autoStartPending=true;
    int hostProcessId;
    DateTime hostStartedUtc=DateTime.MaxValue;
    int failures;
    // Checks in a row that the host left unanswered in time, and whether the last failure was only a late answer.
    int slowChecks;bool lateAnswer;
    long updateSize,updateReceived;
    DateTime nextAttempt=DateTime.MinValue;
    string status="Ready to connect",jiraUrl;
    object[] addresses=new object[0];
    readonly bool preview,reopen;
    Dictionary<string,object> activeRunAlert,pendingChat;
    DateTime nextRunPoll=DateTime.MinValue;
    public Task Ready{get{return initialized.Task;}}

    [STAThread] public static void Main(string[] args){
        System.Net.ServicePointManager.DefaultConnectionLimit=64;
        System.Net.ServicePointManager.Expect100Continue=false;
        Application.EnableVisualStyles();Application.SetCompatibleTextRenderingDefault(false);
        bool preview=Array.IndexOf(args,"--preview")>=0;
        string identity=System.Security.Principal.WindowsIdentity.GetCurrent().User.Value;
        using(var wake=new EventWaitHandle(false,EventResetMode.AutoReset,"Local\\PocketCodeDesktopWake-"+identity)){
            bool created;using(var mutex=new Mutex(true,"Local\\PocketCodeDesktop-"+identity,out created)){
                if(!created&&!preview){wake.Set();return;}
                try{using(var form=new PocketDesktop(args,preview)){
                    var registration=ThreadPool.RegisterWaitForSingleObject(wake,(_,timedOut)=>{try{if(form.IsHandleCreated&&!form.IsDisposed)form.BeginInvoke((Action)(()=>form.RestoreWindow()));}catch(InvalidOperationException){}},null,-1,false);
                    try{Application.Run(form);}finally{registration.Unregister(null);}
                }}catch(Exception error){MessageBox.Show(error.Message,"Pocket Code",MessageBoxButtons.OK,MessageBoxIcon.Error);}
            }
        }
    }
    public PocketDesktop(string[] args,bool previewMode){
        preview=previewMode;storage=Environment.GetEnvironmentVariable("POCKET_DATA_DIR")??Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile),".pocket-code");
        settingsFile=Path.Combine(storage,"desktop.json");preferences=new DesktopPreferences();
        string reopenFile=Path.Combine(storage,"desktop-update","reopen.txt");reopen=!preview&&Array.IndexOf(args,"--updated")>=0&&File.Exists(reopenFile);
        if(!preview&&File.Exists(reopenFile))try{File.Delete(reopenFile);}catch(IOException){}catch(UnauthorizedAccessException){}
        if(!preview&&File.Exists(settingsFile))try{preferences=json.Deserialize<DesktopPreferences>(File.ReadAllText(settingsFile))??preferences;}catch{}
        int source=Array.IndexOf(args,"--source");if(source>=0&&source+1<args.Length)preferences.Source=Path.GetFullPath(args[source+1]);
        else if(File.Exists(Path.Combine(AppDomain.CurrentDomain.BaseDirectory,"host","package.json")))preferences.Source=Path.Combine(AppDomain.CurrentDomain.BaseDirectory,"host");
        if(String.IsNullOrEmpty(preferences.Source))preferences.Source=AppDomain.CurrentDomain.BaseDirectory;
        Text="Pocket Code";ClientSize=new Size(1280,850);MinimumSize=new Size(900,640);StartPosition=FormStartPosition.CenterScreen;
        BackColor=InitialBackground;AutoScaleMode=AutoScaleMode.Dpi;Icon=Icon.ExtractAssociatedIcon(Application.ExecutablePath)??SystemIcons.Application;Controls.Add(web);
        HandleCreated+=(_,e)=>ApplyWindowTheme(true,InitialBackground,Color.FromArgb(241,238,231),Color.FromArgb(65,64,58));
        var menu=new ContextMenuStrip();trayOpen=menu.Items.Add("",null,(_,e)=>RestoreWindow());menu.Items.Add(new ToolStripSeparator());trayExit=menu.Items.Add("",null,async(_,e)=>await ExitApp());LocalizeTray();
        tray.Text="Pocket Code";tray.Icon=Icon;tray.ContextMenuStrip=menu;tray.Visible=!preview;tray.DoubleClick+=(_,e)=>RestoreWindow();
        tray.BalloonTipClicked+=(_,e)=>{OpenRunAlert();CompleteRunAlert();};tray.BalloonTipClosed+=(_,e)=>CompleteRunAlert();
        FormClosing+=(_,e)=>{if(!exiting&&e.CloseReason==CloseReason.UserClosing){e.Cancel=true;Hide();}else{timer.Stop();if(owner!=null){owner.Dispose();owner=null;}tray.Visible=false;}};
        timer.Tick+=async(_,e)=>await Poll();
        Shown+=async(_,e)=>{
            if(Array.IndexOf(args,"--background")>=0&&!reopen)Hide();
            Task startupPoll=null;
            if(!preview){
                // Start checking or launching the local provider runtime alongside WebView2 initialization.
                // Host polling must not depend on this write; a later settings change saves again.
                try{Save();}catch(IOException){}catch(UnauthorizedAccessException){}
                timer.Start();startupPoll=Poll();
            }
            try{await InitializeWeb();}catch(Exception error){status=error.Message;initialized.TrySetException(error);MessageBox.Show(error.Message+"\nRun the desktop installer again. Microsoft Edge WebView2 Runtime must be installed.","Pocket Code",MessageBoxButtons.OK,MessageBoxIcon.Error);return;}
            if(startupPoll!=null)await startupPoll;};
    }
    async Task InitializeWeb(){
        string ui=Path.Combine(AppDomain.CurrentDomain.BaseDirectory,"ui");if(!File.Exists(Path.Combine(ui,"index.html")))throw new FileNotFoundException("Desktop interface is missing.");
        string profile=preview?Path.Combine(Path.GetTempPath(),"PocketCodeDesktopPreview"):Path.Combine(storage,"desktop-webview");
        var environment=await CoreWebView2Environment.CreateAsync(null,profile);await web.EnsureCoreWebView2Async(environment);
        // Files dragged from Explorer reach the composer's drop zone; navigation by drop stays cancelled below.
        web.AllowExternalDrop=true;
        var core=web.CoreWebView2;core.SetVirtualHostNameToFolderMapping("pocket-code.internal",ui,CoreWebView2HostResourceAccessKind.DenyCors);
        core.Settings.AreHostObjectsAllowed=false;core.Settings.AreDevToolsEnabled=false;core.Settings.AreDefaultContextMenusEnabled=false;core.Settings.IsStatusBarEnabled=false;core.Settings.IsPasswordAutosaveEnabled=false;core.Settings.IsGeneralAutofillEnabled=false;
        core.Settings.IsZoomControlEnabled=false;core.Settings.IsPinchZoomEnabled=false;web.ZoomFactor=1;
        core.NavigationStarting+=(_,e)=>{Uri uri;if(!Uri.TryCreate(e.Uri,UriKind.Absolute,out uri)||uri.GetLeftPart(UriPartial.Authority)!=Origin||uri.AbsolutePath!="/index.html")e.Cancel=true;};
        core.NewWindowRequested+=(_,e)=>{e.Handled=true;Uri uri;if(e.IsUserInitiated&&Uri.TryCreate(e.Uri,UriKind.Absolute,out uri)&&(uri.Scheme=="https"||uri.Scheme=="http"))OpenUrl(e.Uri);};
        core.PermissionRequested+=(_,e)=>e.State=CoreWebView2PermissionState.Deny;
        core.DownloadStarting+=(_,e)=>{e.Cancel=true;if(e.DownloadOperation.MimeType!="application/pdf"||!e.DownloadOperation.Uri.StartsWith("data:application/pdf",StringComparison.OrdinalIgnoreCase))return;using(var dialog=new SaveFileDialog{Filter="PDF document|*.pdf",FileName="document.pdf",AddExtension=true,DefaultExt="pdf"}){if(dialog.ShowDialog(this)==DialogResult.OK){e.ResultFilePath=dialog.FileName;e.Handled=true;e.Cancel=false;}}};
        core.AddWebResourceRequestedFilter("*",CoreWebView2WebResourceContext.All);
        core.WebResourceRequested+=(_,e)=>{Uri uri;if(Uri.TryCreate(e.Request.Uri,UriKind.Absolute,out uri)&&(uri.GetLeftPart(UriPartial.Authority)==Origin||uri.Scheme=="data"||uri.Scheme=="blob"||DesktopReadPolicy.AllowsMiroResource(e.Request.Uri,e.ResourceContext==CoreWebView2WebResourceContext.Document)||e.ResourceContext==CoreWebView2WebResourceContext.Image&&uri.Scheme=="https"))return;e.Response=core.Environment.CreateWebResourceResponse(new MemoryStream(),403,"External request blocked","");};
        core.WebMessageReceived+=async(_,e)=>await Bridge(e.Source,e.WebMessageAsJson);
        core.ProcessFailed+=(_,e)=>WebProcessFailed(e.ProcessFailedKind);
        core.NavigationCompleted+=(_,e)=>{if(e.IsSuccess){webReady=true;if(Visible)web.Focus();Push();initialized.TrySetResult(true);}else initialized.TrySetException(new InvalidOperationException("Desktop interface could not load."));};
        core.Navigate(Origin+"/index.html?desktop=1");
    }
    // A crashed or hung interface process must not leave a blank window: the host and its tasks keep running meanwhile.
    int renderRestarts;DateTime renderRestartAt=DateTime.MinValue;bool unresponsivePrompt;
    void WebProcessFailed(CoreWebView2ProcessFailedKind kind){
        if(exiting||IsDisposed)return;
        Log("Interface process failed: "+kind);
        if(kind==CoreWebView2ProcessFailedKind.RenderProcessUnresponsive){
            if(unresponsivePrompt)return;unresponsivePrompt=true;
            BeginInvoke((Action)(()=>{try{bool ru=preferences.RunLanguage=="ru";var answer=MessageBox.Show(this,ru?"Интерфейс не отвечает. Перезагрузить окно? Сервер ПК и задачи продолжат работу.":"The interface is not responding. Reload the window? The PC host and its tasks keep running.","Pocket Code",MessageBoxButtons.YesNo,MessageBoxIcon.Warning,MessageBoxDefaultButton.Button2);if(answer==DialogResult.Yes&&web.CoreWebView2!=null)web.CoreWebView2.Reload();}finally{unresponsivePrompt=false;}}));
            return;
        }
        if(kind==CoreWebView2ProcessFailedKind.RenderProcessExited||kind==CoreWebView2ProcessFailedKind.FrameRenderProcessExited){
            // One automatic reload per minute; a crash loop is left for the person instead of spinning.
            if(DateTime.UtcNow-renderRestartAt<TimeSpan.FromMinutes(1)&&renderRestarts>0)return;
            renderRestarts++;renderRestartAt=DateTime.UtcNow;BeginInvoke((Action)(()=>{try{if(web.CoreWebView2!=null)web.CoreWebView2.Reload();}catch(InvalidOperationException){}}));
            return;
        }
        if(kind==CoreWebView2ProcessFailedKind.BrowserProcessExited){
            // The WebView2 control cannot be reused after its browser process exits: recreate it.
            BeginInvoke((Action)(async()=>{try{webReady=false;Controls.Remove(web);web.Dispose();web=NewWebView();Controls.Add(web);await InitializeWeb();}catch(Exception error){Log("Interface restart failed: "+error.Message);}}));
        }
    }
    // The tray menu follows the interface language the window reports with its alert settings.
    ToolStripItem trayOpen,trayExit;
    void LocalizeTray(){bool ru=preferences.RunLanguage=="ru";if(trayOpen==null)return;trayOpen.Text=ru?"Открыть":"Open";trayExit.Text=ru?"Выход":"Exit";}
    void Log(string line){try{Directory.CreateDirectory(storage);File.AppendAllText(Path.Combine(storage,"desktop-window.log"),DateTime.UtcNow.ToString("o")+" "+line+Environment.NewLine);}catch(IOException){}catch(UnauthorizedAccessException){}}
    async Task Bridge(string source,string payload){
        Uri origin;if(!Uri.TryCreate(source,UriKind.Absolute,out origin)||origin.GetLeftPart(UriPartial.Authority)!=Origin||origin.AbsolutePath!="/index.html")return;
        object id=null;try{
            var message=json.Deserialize<Dictionary<string,object>>(payload);if(!message.TryGetValue("id",out id)||!message.ContainsKey("action"))return;
            string action=message["action"] as string;object result;
            if(action=="dictation"){
                if(!ContainsFocus)throw new InvalidOperationException("Focus Pocket Code before starting dictation.");
                web.Focus();keybd_event(0x5B,0,0,UIntPtr.Zero);keybd_event(0x48,0,0,UIntPtr.Zero);keybd_event(0x48,0,2,UIntPtr.Zero);keybd_event(0x5B,0,2,UIntPtr.Zero);result=true;
            }else if(action=="window-theme"){
                ApplyWindowTheme(message.ContainsKey("dark")&&message["dark"] is bool&&(bool)message["dark"],ThemeColor(message,"background"),ThemeColor(message,"foreground"),ThemeColor(message,"border"));result=true;
            }else if(action=="open-project-folder"){
                if(preview)throw new InvalidOperationException("Open folders from the desktop application.");
                string endpoint=DesktopProjectFolder.ScopedRead(Field(message,"cwd"),Field(message,"path"));
                var listing=await Send(reader,endpoint,false) as Dictionary<string,object>;
                if(listing==null)throw new InvalidOperationException("The host could not confirm this folder.");
                using(Process.Start(DesktopProjectFolder.Explorer(Field(listing,"path")))){}
                result=true;
            }else if(action=="run-alerts"){
                if(preview){result=true;}else{
                    preferences.RunAlerts=message.ContainsKey("enabled")&&message["enabled"] is bool&&(bool)message["enabled"];
                    preferences.RunLanguage=message.ContainsKey("language")&&Convert.ToString(message["language"])=="ru"?"ru":"en";
                    LocalizeTray();
                    if(!preferences.RunAlerts){preferences.PendingRunAlerts=new object[0];preferences.NotificationCursor=0;preferences.NotificationSeen=new string[0];activeRunAlert=null;}
                    Save();result=true;
                }
            }else if(action=="chat-mutes"){
                if(!preview){
                    object rows;if(!message.TryGetValue("mutedChats",out rows))throw new ArgumentException("Missing chat mute list.");
                    DesktopRunAlertBatch.SetMuted(preferences,rows,DateTimeOffset.UtcNow.ToUnixTimeMilliseconds());
                    Save();
                }
                result=true;
            }else if(action=="notification-pending"){
                result=new{chat=pendingChat};pendingChat=null;
            }else if(action=="provider-logout"){
                string provider=message.ContainsKey("provider")?message["provider"] as string:"";
                if(preview||!Regex.IsMatch(provider??"",@"^(claude|codex|copilot|gemini)$"))throw new InvalidOperationException("Invalid provider.");
                result=await Send(reader,"/provider-connections/"+provider+"/logout",true);
            }else if(action=="provider-login-cancel"){
                string provider=message.ContainsKey("provider")?message["provider"] as string:"";
                if(preview||!Regex.IsMatch(provider??"",@"^(claude|codex|copilot|gemini)$"))throw new InvalidOperationException("Invalid provider.");
                result=await Send(reader,"/provider-connections/"+provider+"/login/cancel",true);
            }else if(action=="provider-login"){
                string provider=message.ContainsKey("provider")?message["provider"] as string:"",method=message.ContainsKey("method")?message["method"] as string:"";
                if(preview||!Regex.IsMatch(provider??"",@"^(claude|codex|copilot|gemini)$")||!Regex.IsMatch(method??"",@"^(browser|console|sso|device|key|token|accessToken)$"))throw new InvalidOperationException("Invalid sign-in method.");
                result=await Send(reader,"/provider-connections/"+provider+"/login/"+method,true);
            }else if(action=="write"){
                string endpoint=message.ContainsKey("endpoint")?message["endpoint"] as string:null;
                if(preview||!DesktopReadPolicy.AllowsWrite(endpoint)||!message.ContainsKey("data"))throw new InvalidOperationException("This desktop action is not allowed.");
                string raw=await SendRaw(reader,endpoint,true,json.Serialize(message["data"]));
                ReplyRawJson("{\"id\":"+json.Serialize(id)+",\"value\":"+raw+"}");return;
            }else if(action=="read"){
                string endpoint=message.ContainsKey("endpoint")?message["endpoint"] as string:null;
                if(preview||!DesktopReadPolicy.Allows(endpoint))throw new InvalidOperationException("This desktop request is not allowed.");
                string raw;
                await reads.WaitAsync();try{raw=await SendRaw(reader,endpoint,false);}finally{reads.Release();}
                ReplyRawJson("{\"id\":"+json.Serialize(id)+",\"value\":"+raw+"}");return;
            }else{
                if(action=="pairing-role"){
                      string role=message.ContainsKey("role")?message["role"] as string:"host";string workspaceId=message.ContainsKey("workspaceId")?message["workspaceId"] as string:null;
                      if(preview||!Regex.IsMatch(role??"",@"^(host|viewer|developer|reviewer|qa)$"))throw new InvalidOperationException("Invalid invitation role.");
                      await Send(reader,"/pairing-role",true,json.Serialize(new{role=role,workspaceId=workspaceId}));LoadPairing();
                  }else if(action=="pairing-rotate"){if(!preview&&online){await Send(reader,"/pairing/rotate",true);LoadPairing();}
                  }else if(action=="open-logs"){if(!preview){Directory.CreateDirectory(storage);Process.Start(new ProcessStartInfo("explorer.exe","\""+storage+"\""){UseShellExecute=true});}
                  }else if(action=="device-disconnect"||action=="device-rename"||action=="device-approve"||action=="device-reject"){
                    string deviceId=message.ContainsKey("deviceId")?message["deviceId"] as string:null;Guid parsed;
                    if(preview||!Guid.TryParse(deviceId,out parsed))throw new InvalidOperationException("Invalid device.");
                    if(action=="device-disconnect"){result=await Send(reader,"/devices/"+parsed+"/disconnect",true);LoadPairing();}
                    else if(action=="device-approve"||action=="device-reject"){result=await Send(reader,"/devices/"+parsed+(action=="device-approve"?"/approve":"/reject"),true);}
                    else{string deviceName=message.ContainsKey("name")?message["name"] as string:null;if(String.IsNullOrWhiteSpace(deviceName)||deviceName.Length>80)throw new InvalidOperationException("Invalid device name.");result=await Send(reader,"/devices/"+parsed+"/rename",true,json.Serialize(new{name=deviceName}));}
                }
                else if(action=="restart-host"){if(!preview&&!online&&!changing){changing=true;Push();try{while(polling&&!exiting)await Task.Delay(50);if(!exiting&&!online&&(owner==null||owner.ActiveCount==0)){if(owner!=null){owner.Dispose();owner=null;}nextAttempt=DateTime.MinValue;Launch();timer.Interval=500;}}finally{changing=false;Push();}}}
                else if(action=="jira"){if(!preview&&jiraUrl!=null)OpenUrl(jiraUrl);}
                else if(action=="check-update"){await Send(reader,"/updates/check",true);StartUpdate();}
                else if(action=="settings"){
                    if(preview)throw new InvalidOperationException("Preview settings are not saved.");
                    if(message.ContainsKey("autoUpdate"))preferences.AutoUpdate=(bool)message["autoUpdate"];
                    if(message.ContainsKey("startup"))SetStartup((bool)message["startup"]);
                    if(message.ContainsKey("autoReconnect"))preferences.AutoReconnect=(bool)message["autoReconnect"];
                    if(message.ContainsKey("keepAwake")){preferences.KeepAwake=(bool)message["keepAwake"];UpdateKeepAwake();}
                    if(message.ContainsKey("phoneAccess"))preferences.Connect=(bool)message["phoneAccess"];
                    if(message.ContainsKey("internet"))preferences.Internet=(bool)message["internet"];
                    Save();
                }else if(action!="state")throw new InvalidOperationException("Unknown desktop action.");result=Snapshot();
            }Reply(new{id=id,value=result});
        }catch(DesktopBridgeFailure error){Reply(new{id=id,error=error.Message,code=error.Code,status=error.Status});}
        catch(Exception error){Reply(new{id=id,error=error.Message});}
    }
    void ReplyRawJson(string payload){if(exiting||IsDisposed)return;try{if(web.CoreWebView2!=null)web.CoreWebView2.PostWebMessageAsJson(payload);}catch(InvalidOperationException){}catch(ArgumentException){}}
    void Reply(object message){ReplyRawJson(json.Serialize(message));}
    void Push(){if(webReady&&!exiting)Reply(new{state=Snapshot()});}
    static string Field(Dictionary<string,object> item,string name){object value;return item.TryGetValue(name,out value)?Convert.ToString(value):"";}
    async Task PollRunNotifications(){
        if(!preferences.RunAlerts||preview||DateTime.UtcNow<nextRunPoll)return;
        nextRunPoll=DateTime.UtcNow.AddSeconds(8);
        try{
            var body=await Send(http,"/activity/events?since="+Math.Max(0,preferences.NotificationCursor-120000),false) as Dictionary<string,object>;
            if(!DesktopRunAlertBatch.Accept(preferences,body))return;Save();ShowNextRunAlert();
        }catch{/* A transient host failure keeps the cursor and queued targets for reconnect. */}
    }
    void ShowNextRunAlert(){
        if(activeRunAlert!=null||!preferences.RunAlerts)return;
        var waiting=new List<object>(preferences.PendingRunAlerts??new object[0]);
        if(waiting.RemoveAll(item=>DesktopRunAlertBatch.Suppressed(preferences,item as Dictionary<string,object>))!=0){
            preferences.PendingRunAlerts=waiting.ToArray();Save();
        }
        if(waiting.Count==0)return;
        activeRunAlert=waiting[0] as Dictionary<string,object>;
        bool ru=preferences.RunLanguage=="ru";string state=Field(activeRunAlert,"status");
        string text=state=="needs_input"?(ru?"Ожидает вашего ответа":"Waiting for your answer"):state=="error"?(ru?"Ошибка — подробности в чате":"Error — open the chat for details"):state=="stopped"?(ru?"Остановлено":"Stopped"):(ru?"Завершено — откройте результат":"Completed — open to view the result");
        string title=Field(activeRunAlert,"title");if(title.Length>120)title=title.Substring(0,120);
        tray.ShowBalloonTip(10000,title==""?"Pocket Code":title,text,state=="error"?ToolTipIcon.Error:state=="needs_input"?ToolTipIcon.Warning:ToolTipIcon.Info);
    }
    void CompleteRunAlert(){
        if(activeRunAlert==null)return;
        string shownId=Field(activeRunAlert,"id");activeRunAlert=null;
        var waiting=new List<object>(preferences.PendingRunAlerts??new object[0]);
        waiting.RemoveAll(item=>item is Dictionary<string,object>&&Field((Dictionary<string,object>)item,"id")==shownId);
        preferences.PendingRunAlerts=waiting.ToArray();try{Save();}catch{}
        // The next native poll presents the next item after Windows finishes its close/click events.
    }
    void OpenRunAlert(){
        if(activeRunAlert==null||DesktopRunAlertBatch.Suppressed(preferences,activeRunAlert))return;
        pendingChat=new Dictionary<string,object>();
        foreach(string name in new[]{"provider","sessionId","jobId","cwd","title"})pendingChat[name]=Field(activeRunAlert,name);
        RestoreWindow();Reply(new{chatNotification=true});
    }
    object Snapshot(){return new{autoUpdate=preferences.AutoUpdate,updateState=updateState,updateVersion=updateVersion,version=AppVersion(),online=online,busy=changing||owner!=null&&!online,hostBusy=online&&hostBusy,tunnelOnline=online&&tunnelOnline,status=status,statusCode=StatusCode(),updateSize=updateSize,updateReceived=updateReceived,failures=failures,nextRetryAt=!online&&nextAttempt>DateTime.UtcNow?(long)(nextAttempt-new DateTime(1970,1,1,0,0,0,DateTimeKind.Utc)).TotalMilliseconds:0,keepAwake=preferences.KeepAwake,logs=failures>0,startup=!preview&&StartupEnabled(),autoReconnect=preferences.AutoReconnect,phoneAccess=preferences.Connect,activePhoneAccess=online&&activePhoneAccess,internet=preferences.Internet,addresses=addresses,jira=jiraUrl!=null};}
    // The window localizes host states by code; free text stays only as the detail of an unexpected failure.
    string StatusCode(){if(online)return "connected";if(status=="Ready to connect")return "ready";if(status=="Disconnected")return "disconnected";if(status.StartsWith("Host unavailable"))return "reconnecting";if(status.StartsWith("Starting the host"))return "starting";if(status.StartsWith("Preparing the host"))return "preparing";if(status=="Disconnect before changing connection mode.")return "mode-locked";return "failed";}
    public void RestoreWindow(){Show();WindowState=FormWindowState.Normal;Activate();web.Focus();}
    void Save(){if(preview)return;Directory.CreateDirectory(storage);string temp=settingsFile+".tmp";File.WriteAllText(temp,json.Serialize(preferences),Encoding.UTF8);
        // Right after an update handoff another process can briefly hold desktop.json without delete sharing.
        for(int attempt=1;;attempt++){try{if(File.Exists(settingsFile))File.Replace(temp,settingsFile,null);else File.Move(temp,settingsFile);return;}catch(IOException){if(attempt==5)throw;Thread.Sleep(100);}}}
    bool StartupEnabled(){using(var key=Registry.CurrentUser.OpenSubKey(RunKey))return key!=null&&key.GetValue("PocketCode")!=null;}
    void SetStartup(bool enabled){using(var key=Registry.CurrentUser.CreateSubKey(RunKey)){if(enabled)key.SetValue("PocketCode","\""+Application.ExecutablePath+"\" --background --source \""+preferences.Source+"\"");else key.DeleteValue("PocketCode",false);}}
    async Task<object> Send(HttpClient client,string endpoint,bool post,string requestBody="{}"){
        string body=await SendRaw(client,endpoint,post,requestBody);
        try{return json.DeserializeObject(body);}catch{return null;}
    }
    async Task<string> SendRaw(HttpClient client,string endpoint,bool post,string requestBody="{}"){
        string token=File.ReadAllText(Path.Combine(storage,"connection-key.txt")).Trim();
        using(var request=new HttpRequestMessage(post?HttpMethod.Post:HttpMethod.Get,"http://127.0.0.1:4318/api"+endpoint)){
            request.Headers.Authorization=new System.Net.Http.Headers.AuthenticationHeaderValue("Bearer",token);if(post)request.Content=new StringContent(requestBody,Encoding.UTF8,"application/json");
            HttpResponseMessage sent;
            try{sent=await client.SendAsync(request);}
            catch(HttpRequestException){throw new DesktopBridgeFailure("host_unreachable","The PC host is not answering.");}
            catch(TaskCanceledException){throw new DesktopBridgeFailure("host_timeout","The PC host did not answer in time.");}
            using(var response=sent){
                string body=await response.Content.ReadAsStringAsync();
                if(!response.IsSuccessStatusCode){object parsed=null;try{parsed=json.DeserializeObject(body);}catch{}
                var fields=parsed as Dictionary<string,object>;throw new DesktopBridgeFailure("host_response",fields!=null&&fields.ContainsKey("error")?Convert.ToString(fields["error"]):"Host request failed: "+(int)response.StatusCode,(int)response.StatusCode);}
                string trimmed=body==null?"":body.Trim();
                if(trimmed.Length==0)return "null";
                char first=trimmed[0];
                if(first=='{'||first=='['||first=='"'||first=='-'||char.IsDigit(first)||trimmed=="true"||trimmed=="false"||trimmed=="null")return trimmed;
                return json.Serialize(body);
            }
        }
    }
    Task<object> Request(string endpoint,bool post=false){return Send(http,"/"+endpoint,post);}
    async Task<bool> Check(){lateAnswer=false;try{
        var runtime=(Dictionary<string,object>)await Request("runtime");
        if(Field(runtime,"applicationId")!="app.pocketcode.host")return false;
        if(runtime.ContainsKey("desktopCheckRequestedAt")){long requested=Convert.ToInt64(runtime["desktopCheckRequestedAt"]);if(requested>lastRequestedUpdate){lastRequestedUpdate=requested;StartUpdate();}}
        hostBusy=runtime.ContainsKey("busy")&&Convert.ToBoolean(runtime["busy"]);
        tunnelOnline=runtime.ContainsKey("internet")&&Convert.ToBoolean(runtime["internet"]);
        legacyPhoneAccess=!runtime.ContainsKey("phoneAccess");
        activePhoneAccess=legacyPhoneAccess?tunnelOnline:Convert.ToBoolean(runtime["phoneAccess"]);
        int pid;
        if(Int32.TryParse(Field(runtime,"processId"),out pid)&&pid!=hostProcessId){
            hostProcessId=pid;hostStartedUtc=DateTime.MaxValue;
            try{using(var process=Process.GetProcessById(pid))hostStartedUtc=process.StartTime.ToUniversalTime();}
            catch(ArgumentException){}catch(InvalidOperationException){}catch(System.ComponentModel.Win32Exception){}
        }
        status="Pocket Code "+runtime["version"]+(owner==null?" · existing host":" · connected");return true;
    }catch(DesktopBridgeFailure failure){lateAnswer=failure.Code=="host_timeout";return false;}catch{return false;}}
    async Task Poll(){
        if(preview||polling||changing||exiting)return;polling=true;
        try{
            bool wasOnline=online;
            bool answered=await Check();if(exiting||changing)return;
            // A busy host that answers late, or one whose own process is still alive (waking from sleep, replacing itself for an
            // update), is still running: the window stays connected, and chats stay usable, until the third missed check in a row.
            // A host started elsewhere that refuses the connection is gone and is reported at once.
            if(answered)slowChecks=0;else if(wasOnline&&(lateAnswer||owner!=null&&owner.ActiveCount>0)&&++slowChecks<3)return;
            online=answered;
            if(online){
                failures=0;autoStartPending=false;
                if(!wasOnline)Push();
                LoadPairing();await PollUpdate();await PollRunNotifications();
                if(activePhoneAccess)await PollDevices();else phoneOnline=false;
                UpdateKeepAwake();tray.Text=preferences.RunLanguage=="ru"?"Pocket Code · подключено":"Pocket Code · connected";return;
            }
            phoneOnline=false;activePhoneAccess=false;hostProcessId=0;hostStartedUtc=DateTime.MaxValue;UpdateKeepAwake();
            addresses=new object[0];jiraUrl=null;if(owner!=null&&owner.ActiveCount==0){owner.Dispose();owner=null;nextAttempt=DateTime.UtcNow.AddSeconds(Math.Min(60,5*Math.Pow(2,Math.Min(failures++,4))));}
            if(owner!=null){status="Starting the host / restoring connection…";return;}
            status=preferences.AutoReconnect?"Host unavailable. Reconnecting…":"Disconnected";tray.Text=preferences.RunLanguage=="ru"?"Pocket Code · нет подключения":"Pocket Code · disconnected";
            if((autoStartPending||preferences.AutoReconnect)&&DateTime.UtcNow>=nextAttempt){autoStartPending=false;Launch();}
        }catch(Exception error){status=error.Message;nextAttempt=DateTime.UtcNow.AddSeconds(30);}finally{polling=false;timer.Interval=!online&&owner!=null?500:4000;Push();}
    }
    void Launch(){
        string script=Path.Combine(preferences.Source,"scripts","start.ps1");if(!File.Exists(script))throw new FileNotFoundException("Pocket Code source folder is missing. Run the installer from its new location.");
        string networkOptions=!preferences.Connect?" -BindAddress 127.0.0.1":preferences.Internet?" -Internet":"";
        Directory.CreateDirectory(storage);string command="& '"+script.Replace("'","''")+"' -Desktop"+networkOptions+" *> '"+Path.Combine(storage,"desktop-launch.log").Replace("'","''")+"'";
        owner=PocketCodeOwnedHost.Start(Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.System),@"WindowsPowerShell\v1.0\powershell.exe"),"-NoProfile -NonInteractive -ExecutionPolicy Bypass -EncodedCommand "+Convert.ToBase64String(Encoding.Unicode.GetBytes(command)),preferences.Source,true);status="Preparing the host. First launch may take several minutes.";
    }
    async Task ExitApp(){if(exiting||changing)return;changing=true;try{
        if(owner==null&&online)await Request("runtime/stop",true);exiting=true;timer.Stop();if(owner!=null){owner.Dispose();owner=null;}tray.Visible=false;Close();
    }catch(Exception error){status=error.Message;RestoreWindow();Push();}finally{changing=false;}}
    void LoadPairing(){
        addresses=new object[0];jiraUrl=null;
        string file=Path.Combine(storage,"pairing.html");
        try{
            // An independently launched host can share this storage with a previous host.
            if(!File.Exists(file)||File.GetLastWriteTimeUtc(file)<hostStartedUtc)return;
            string html=File.ReadAllText(file);var items=new List<object>();
            if(legacyPhoneAccess||activePhoneAccess){
                foreach(Match match in Regex.Matches(html,"src=\"(data:image/png;base64,[^\"]+)\"[^>]*>\\s*<code>([^<]+)</code>")){
                    string url=System.Net.WebUtility.HtmlDecode(match.Groups[2].Value);
                    if(url.StartsWith("https://",StringComparison.OrdinalIgnoreCase)&&!tunnelOnline)continue;
                    items.Add(new{image=match.Groups[1].Value,url=url});
                }
                if(legacyPhoneAccess)activePhoneAccess=tunnelOnline||items.Count>0;
            }
            addresses=items.ToArray();var setup=Regex.Match(html,"href=\"(http://127\\.0\\.0\\.1:4318/setup/jira#[^\"]+)\"");jiraUrl=setup.Success?System.Net.WebUtility.HtmlDecode(setup.Groups[1].Value):null;
        }catch(IOException){}catch(UnauthorizedAccessException){}
    }
    /** Sleep is blocked only on mains power while agents run or a phone is online; closing the lid still sleeps. */
    void UpdateKeepAwake(){bool awake=preferences.KeepAwake&&online&&(hostBusy||phoneOnline)&&SystemInformation.PowerStatus.PowerLineStatus==PowerLineStatus.Online;try{SetThreadExecutionState(awake?ContinuousState|SystemRequired:ContinuousState);}catch(EntryPointNotFoundException){}}
    /** A newly paired or waiting device is announced on the PC, so an unexpected pairing does not go unnoticed. */
    async Task PollDevices(){
        if(preview||DateTime.UtcNow<nextDevicePoll)return;nextDevicePoll=DateTime.UtcNow.AddSeconds(10);
        try{var list=await Send(http,"/devices",false) as object[];if(list==null)return;bool ru=preferences.RunLanguage=="ru",any=false;var seen=new HashSet<string>();
            foreach(object item in list){var device=item as Dictionary<string,object>;if(device==null)continue;string id=Field(device,"id"),state=Field(device,"status"),via=Field(device,"via");if(state=="online")any=true;
                seen.Add(id);string previous;deviceStates.TryGetValue(id,out previous);deviceStates[id]=state;bool waiting=state=="pending"&&previous!="pending",added=state!="pending"&&(previous==null||previous=="pending");
                if(devicesLoaded&&activeRunAlert==null&&(waiting||added)){
                    string route=via=="internet"?(ru?"через интернет":"through the internet"):via=="tailscale"?"Tailscale":via=="lan"?"Wi-Fi":"";string name=Field(device,"name")+(route==""?"":" ("+route+")");
                    if(state=="pending")tray.ShowBalloonTip(10000,ru?"Подтвердите новое устройство":"Confirm a new device",name+(ru?". Откройте Настройки → Подключение и нажмите «Разрешить» или «Отклонить».":". Open Settings → Connection and choose Allow or Decline."),ToolTipIcon.Warning);
                    else tray.ShowBalloonTip(10000,ru?"Новое устройство":"New device",name+(ru?". Не вы? Отключите его в Настройки → Подключение.":". Not you? Disconnect it in Settings → Connection."),ToolTipIcon.Info);
                }}
            foreach(string key in new List<string>(deviceStates.Keys))if(!seen.Contains(key))deviceStates.Remove(key);
            phoneOnline=any;devicesLoaded=true;
        }catch{/* Older hosts without device management keep working. */}
    }
    void OpenUrl(string url){Process.Start(new ProcessStartInfo(url){UseShellExecute=true});}
    protected override void Dispose(bool disposing){if(disposing){timer.Dispose();tray.Dispose();web.Dispose();http.Dispose();reader.Dispose();if(owner!=null)owner.Dispose();}base.Dispose(disposing);}
}
