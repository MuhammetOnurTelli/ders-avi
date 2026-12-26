Option Explicit

Dim fso, shell, scriptDir, url, statusUrl, i, browserCmd
Set fso = CreateObject("Scripting.FileSystemObject")
Set shell = CreateObject("WScript.Shell")

scriptDir = fso.GetParentFolderName(WScript.ScriptFullName)
url = "http://127.0.0.1:4173"
statusUrl = url & "/api/status"

Function IsServerReady(u)
  On Error Resume Next
  Dim http
  Set http = CreateObject("WinHttp.WinHttpRequest.5.1")
  http.SetTimeouts 400, 400, 400, 400
  http.Open "GET", u, False
  http.Send
  If Err.Number = 0 And http.Status = 200 Then
    IsServerReady = True
  Else
    IsServerReady = False
  End If
  Err.Clear
  On Error GoTo 0
End Function

If Not IsServerReady(statusUrl) Then
  shell.CurrentDirectory = scriptDir
  shell.Run "node """ & scriptDir & "\server.js""", 0, False
  For i = 1 To 25
    WScript.Sleep 200
    If IsServerReady(statusUrl) Then Exit For
  Next
End If

If Not IsServerReady(statusUrl) Then
  MsgBox "Ders Avi yerel sunucusu baslatilamadi." & vbCrLf & "Bilgisayarda Node.js kurulu oldugundan emin olun.", vbExclamation, "Ders Avi"
  WScript.Quit 1
End If

Function FindBrowser()
  Dim candidates, c, pf, pf86, localApp
  pf = shell.ExpandEnvironmentStrings("%ProgramFiles%")
  pf86 = shell.ExpandEnvironmentStrings("%ProgramFiles(x86)%")
  localApp = shell.ExpandEnvironmentStrings("%LOCALAPPDATA%")
  candidates = Array( _
    pf & "\Google\Chrome\Application\chrome.exe", _
    pf86 & "\Google\Chrome\Application\chrome.exe", _
    localApp & "\Google\Chrome\Application\chrome.exe", _
    pf86 & "\Microsoft\Edge\Application\msedge.exe", _
    pf & "\Microsoft\Edge\Application\msedge.exe" _
  )
  For Each c In candidates
    If fso.FileExists(c) Then
      FindBrowser = c
      Exit Function
    End If
  Next
  FindBrowser = ""
End Function

browserCmd = FindBrowser()
If browserCmd <> "" Then
  shell.Run """" & browserCmd & """ --app=" & url & " --window-size=780,900", 1, False
Else
  shell.Run url, 1, False
End If
