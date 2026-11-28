' Starts CNC Studio as its own app window with no black console window.
' Usage (set up by the installer):  wscript.exe launch.vbs "<full path to node.exe>"
Set sh = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
here = fso.GetParentFolderName(WScript.ScriptFullName)
app = fso.GetParentFolderName(fso.GetParentFolderName(here))
node = "node"
If WScript.Arguments.Count > 0 Then node = WScript.Arguments(0)
sh.CurrentDirectory = app
sh.Run """" & node & """ """ & app & "\scripts\start.mjs"" --app", 0, False
