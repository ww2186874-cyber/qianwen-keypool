' ---------------------------------------------------------------------------
' Start the Keypool gateway hidden and wait for it, so the exit code the
' "Keypool Gateway" scheduled task sees is node's own exit code.
'
'   * the project root is the parent of this script's folder
'   * node comes from %ProgramFiles%\nodejs\node.exe, else the first node.exe
'     found on PATH
'   * if /admin/status already answers, an instance is running: exit 0
'
' Run manually with: wscript //B //NoLogo "%~dp0start-gateway.vbs"
' ---------------------------------------------------------------------------

Option Explicit

Const STATUS_URL = "http://127.0.0.1:8788/admin/status"
Const PROBE_TIMEOUT_MS = 1500
Const SERVER_SCRIPT = "server.mjs"
Const NODE_RELATIVE_PATH = "nodejs\node.exe"

Dim fso, shell, scriptFolder, projectRoot, serverPath, nodePath, exitCode

Set fso = CreateObject("Scripting.FileSystemObject")
Set shell = CreateObject("WScript.Shell")

scriptFolder = fso.GetParentFolderName(WScript.ScriptFullName)
projectRoot = TrimSeparator(fso.GetParentFolderName(scriptFolder))
serverPath = fso.BuildPath(projectRoot, SERVER_SCRIPT)
If Not fso.FileExists(serverPath) Then
  WScript.Quit 1
End If

' Any HTTP response means the port is taken; a second copy would just fail.
If GatewayAnswers(STATUS_URL) Then
  WScript.Quit 0
End If

nodePath = FindNodeExe()
If Len(nodePath) = 0 Then
  WScript.Quit 1
End If

' A hidden window that node inherits, and the project root as its directory.
shell.CurrentDirectory = projectRoot
exitCode = shell.Run("""" & nodePath & """ """ & serverPath & """", 0, True)
If IsEmpty(exitCode) Then
  exitCode = 1
End If
WScript.Quit exitCode

' ---------------------------------------------------------------------------

Function Quote(value)
  Quote = """" & value & """"
End Function

Function TrimSeparator(value)
  If Len(value) > 3 And Right(value, 1) = "\" Then
    TrimSeparator = Left(value, Len(value) - 1)
  Else
    TrimSeparator = value
  End If
End Function

' %ProgramFiles%\nodejs\node.exe first, then whatever PATH resolves to.
Function FindNodeExe()
  Dim candidate, segments, i, folder
  FindNodeExe = ""
  candidate = fso.BuildPath(shell.ExpandEnvironmentStrings("%ProgramFiles%"), NODE_RELATIVE_PATH)
  If fso.FileExists(candidate) Then
    FindNodeExe = candidate
    Exit Function
  End If
  segments = Split(shell.ExpandEnvironmentStrings("%PATH%"), ";")
  For i = 0 To UBound(segments)
    folder = Trim(segments(i))
    If Len(folder) > 0 Then
      candidate = TrimSeparator(folder) & "\node.exe"
      If fso.FileExists(candidate) Then
        FindNodeExe = candidate
        Exit Function
      End If
    End If
  Next
End Function

' Synchronous GET with short timeouts: True only when the port answered.
Function GatewayAnswers(url)
  Dim http, answered
  answered = False
  On Error Resume Next
  Set http = CreateObject("WinHttp.WinHttpRequest.5.1")
  If Err.Number = 0 Then
    http.SetTimeouts PROBE_TIMEOUT_MS, PROBE_TIMEOUT_MS, PROBE_TIMEOUT_MS, PROBE_TIMEOUT_MS
    http.Open "GET", url, False
    http.Send
    If Err.Number = 0 Then answered = True
  End If
  Err.Clear
  On Error GoTo 0
  GatewayAnswers = answered
End Function