// DSH taskbar badge helper.
// A small Windows process that keeps a taskbar overlay icon on the DSH window
// while the host plugin asks for it. Commands on stdin:
//   set <orange|green> <count>
//   clear
// It answers one JSON line per command on stdout. Icons are pre-rendered ICO
// files shipped beside the executable, so no GDI+ drawing is needed at runtime.
using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;

namespace DshTaskbarBadge
{
    [ComImport]
    [Guid("56FDF344-FD6D-11D0-958A-006097C9A090")]
    internal class TaskbarList
    {
    }

    [ComImport]
    [Guid("EA1AFB91-9E28-4B86-90E9-9E9F8A5EEFAF")]
    [InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    internal interface ITaskbarList3
    {
        void HrInit();
        void AddTab(IntPtr hwnd);
        void DeleteTab(IntPtr hwnd);
        void ActivateTab(IntPtr hwnd);
        void SetActiveAlt(IntPtr hwnd);
        void MarkFullscreenWindow(IntPtr hwnd, [MarshalAs(UnmanagedType.Bool)] bool fFullscreen);
        void SetProgressValue(IntPtr hwnd, ulong ullCompleted, ulong ullTotal);
        void SetProgressState(IntPtr hwnd, int tbpFlags);
        void RegisterTab(IntPtr hwndTab, IntPtr hwndMDI);
        void UnregisterTab(IntPtr hwndTab);
        void SetTabOrder(IntPtr hwndTab, IntPtr hwndInsertBefore);
        void SetTabActive(IntPtr hwndTab, IntPtr hwndMDI, uint dwReserved);
        void ThumbBarAddButtons(IntPtr hwnd, uint cButtons, IntPtr pButton);
        void ThumbBarUpdateButtons(IntPtr hwnd, uint cButtons, IntPtr pButton);
        void ThumbBarSetImageList(IntPtr hwnd, IntPtr himl);
        void SetOverlayIcon(IntPtr hwnd, IntPtr hIcon, [MarshalAs(UnmanagedType.LPWStr)] string pszDescription);
        void SetThumbnailTooltip(IntPtr hwnd, [MarshalAs(UnmanagedType.LPWStr)] string pszTip);
        void SetThumbnailClip(IntPtr hwnd, IntPtr prcClip);
        void SetTabProperties(IntPtr hwndTab, int stpFlags);
    }

    internal static class Program
    {
        private delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);

        [DllImport("user32.dll")]
        private static extern bool EnumWindows(EnumWindowsProc lpEnumFunc, IntPtr lParam);

        [DllImport("user32.dll")]
        private static extern bool IsWindowVisible(IntPtr hWnd);

        [DllImport("user32.dll", CharSet = CharSet.Unicode)]
        private static extern int GetWindowText(IntPtr hWnd, StringBuilder lpString, int nMaxCount);

        [DllImport("user32.dll")]
        private static extern int GetWindowTextLength(IntPtr hWnd);

        [DllImport("user32.dll")]
        private static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);

        [DllImport("user32.dll")]
        private static extern bool GetWindowRect(IntPtr hWnd, out RECT lpRect);

        [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        private static extern IntPtr LoadImage(IntPtr hInst, string name, uint type, int cx, int cy, uint flags);

        [DllImport("user32.dll")]
        private static extern bool DestroyIcon(IntPtr hIcon);

        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern IntPtr OpenProcess(uint access, bool inherit, uint pid);

        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        private static extern bool QueryFullProcessImageName(IntPtr hProcess, uint flags, StringBuilder exeName, ref int size);

        [DllImport("kernel32.dll")]
        private static extern bool CloseHandle(IntPtr hObject);

        [DllImport("advapi32.dll", SetLastError = true)]
        private static extern bool OpenProcessToken(IntPtr h, uint access, out IntPtr token);

        [DllImport("advapi32.dll", SetLastError = true)]
        private static extern bool GetTokenInformation(IntPtr token, int cls, IntPtr info, int len, out int ret);

        [DllImport("advapi32.dll")]
        private static extern IntPtr GetSidSubAuthority(IntPtr sid, uint idx);

        [DllImport("advapi32.dll")]
        private static extern IntPtr GetSidSubAuthorityCount(IntPtr sid);

        [DllImport("kernel32.dll")]
        private static extern IntPtr GetCurrentProcess();

        private const uint IMAGE_ICON = 1;
        private const uint LR_LOADFROMFILE = 0x00000010;
        private const uint PROCESS_QUERY_LIMITED_INFORMATION = 0x1000;

        [StructLayout(LayoutKind.Sequential)]
        private struct RECT
        {
            public int Left;
            public int Top;
            public int Right;
            public int Bottom;
        }

        private static string targetPath;
        private static string targetName;
        private static string iconRoot;
        private static ITaskbarList3 taskbar;
        private static readonly List<IntPtr> keptIcons = new List<IntPtr>();
        private static int lastVisibleTitled;
        private static int lastMatched;

        [STAThread]
        private static int Main(string[] args)
        {
            Console.OutputEncoding = new UTF8Encoding(false);
            targetPath = Environment.GetEnvironmentVariable("DSH_TASKBAR_BADGE_TARGET");
            if (string.IsNullOrEmpty(targetPath)) targetPath = "DeepSeek Harness.exe";
            targetName = Path.GetFileNameWithoutExtension(targetPath);
            iconRoot = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "icons");
            try
            {
                taskbar = (ITaskbarList3)Activator.CreateInstance(Type.GetTypeFromCLSID(new Guid("56FDF344-FD6D-11D0-958A-006097C9A090")));
                taskbar.HrInit();
            }
            catch (Exception ex)
            {
                Reply(false, "clear", 0, 0, "taskbar initialization failed: " + ex.GetType().FullName);
                return 1;
            }

            string line;
            while ((line = Console.In.ReadLine()) != null)
            {
                line = line.Trim();
                if (line.Length == 0) continue;
                if (line == "exit" || line == "quit") break;
                if (line == "clear" || line == "none")
                {
                    try
                    {
                        ClearOverlay();
                    }
                    catch (Exception ex)
                    {
                        Reply(false, "none", 0, 0, "clear failed: " + Describe(ex));
                    }
                    continue;
                }
                if (line.StartsWith("set ", StringComparison.OrdinalIgnoreCase))
                {
                    string[] parts = line.Split(new char[] { ' ' }, StringSplitOptions.RemoveEmptyEntries);
                    if (parts.Length != 3)
                    {
                        Reply(false, "unknown", 0, 0, "usage: set <orange|green> <count>");
                        continue;
                    }
                    string color = parts[1].ToLowerInvariant();
                    int count;
                    if (!int.TryParse(parts[2], NumberStyles.Integer, CultureInfo.InvariantCulture, out count) || count < 1)
                    {
                        Reply(false, color, 0, 0, "count must be a positive integer");
                        continue;
                    }
                    try
                    {
                        SetOverlay(color, count);
                    }
                    catch (Exception ex)
                    {
                        Reply(false, color, count, 0, "set failed: " + Describe(ex));
                    }
                    continue;
                }
                Reply(false, "unknown", 0, 0, "unknown command");
            }
            try { ClearOverlay(false); } catch { }
            foreach (IntPtr icon in keptIcons)
            {
                if (icon != IntPtr.Zero) DestroyIcon(icon);
            }
            keptIcons.Clear();
            return 0;
        }

        private static string Describe(Exception ex)
        {
            string message;
            try { message = ex.Message; } catch { message = "(message unavailable)"; }
            return ex.GetType().FullName + ": " + message;
        }

        private static void Reply(bool ok, string color, int count, int windows, string error)
        {
            StringBuilder sb = new StringBuilder();
            sb.Append("{");
            sb.Append("\"ok\":").Append(ok ? "true" : "false");
            sb.Append(",\"color\":\"").Append(EscapeJson(color)).Append("\"");
            sb.Append(",\"count\":").Append(count.ToString(CultureInfo.InvariantCulture));
            sb.Append(",\"windows\":").Append(windows.ToString(CultureInfo.InvariantCulture));
            sb.Append(",\"selfIL\":\"").Append(SelfIntegrity()).Append("\"");
            if (!string.IsNullOrEmpty(error)) sb.Append(",\"error\":\"").Append(EscapeJson(error)).Append("\"");
            sb.Append("}");
            Console.Out.WriteLine(sb.ToString());
            Console.Out.Flush();
        }

        private static string EscapeJson(string s)
        {
            if (s == null) return string.Empty;
            return s.Replace("\\", "\\\\").Replace("\"", "\\\"").Replace("\r", "\\r").Replace("\n", "\\n");
        }

        private static string SelfIntegrity()
        {
            try
            {
                IntPtr token;
                if (!OpenProcessToken(GetCurrentProcess(), 8, out token)) return "?";
                int len = 0;
                GetTokenInformation(token, 25, IntPtr.Zero, 0, out len);
                IntPtr buf = Marshal.AllocHGlobal(len);
                try
                {
                    if (!GetTokenInformation(token, 25, buf, len, out len)) return "?";
                    IntPtr sid = Marshal.ReadIntPtr(buf);
                    byte count = Marshal.ReadByte(GetSidSubAuthorityCount(sid));
                    int rid = Marshal.ReadInt32(GetSidSubAuthority(sid, (uint)(count - 1)));
                    return "0x" + rid.ToString("X", CultureInfo.InvariantCulture);
                }
                finally { Marshal.FreeHGlobal(buf); }
            }
            catch { return "?"; }
        }

        private static string ProcessImagePath(uint pid)
        {
            IntPtr handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid);
            if (handle == IntPtr.Zero) return null;
            try
            {
                StringBuilder pathBuilder = new StringBuilder(1024);
                int size = pathBuilder.Capacity;
                if (!QueryFullProcessImageName(handle, 0, pathBuilder, ref size)) return null;
                return pathBuilder.ToString(0, size);
            }
            finally
            {
                CloseHandle(handle);
            }
        }

        private static List<IntPtr> FindTargetWindows()
        {
            List<IntPtr> result = new List<IntPtr>();
            lastVisibleTitled = 0;
            lastMatched = 0;
            EnumWindows(delegate(IntPtr hWnd, IntPtr lParam)
            {
                if (!IsWindowVisible(hWnd)) return true;
                int titleLength = GetWindowTextLength(hWnd);
                if (titleLength <= 0) return true;
                RECT rect;
                if (!GetWindowRect(hWnd, out rect)) return true;
                if (rect.Right - rect.Left < 240 || rect.Bottom - rect.Top < 160) return true;
                lastVisibleTitled++;
                StringBuilder titleBuilder = new StringBuilder(titleLength + 2);
                GetWindowText(hWnd, titleBuilder, titleBuilder.Capacity);
                string title = titleBuilder.ToString();
                uint pid;
                GetWindowThreadProcessId(hWnd, out pid);
                // Prefer the executable path so a browser page whose title happens to end
                // with the product name can never be mistaken for the DSH window. Fall back
                // to the title only when process metadata cannot be queried at all.
                string imagePath = ProcessImagePath(pid);
                bool matched = imagePath != null && string.Equals(imagePath, targetPath, StringComparison.OrdinalIgnoreCase);
                if (!matched && imagePath == null && title.TrimEnd().EndsWith(targetName, StringComparison.OrdinalIgnoreCase))
                {
                    matched = true;
                }
                if (matched)
                {
                    lastMatched++;
                    result.Add(hWnd);
                }
                return true;
            }, IntPtr.Zero);
            return result;
        }

        private static void ClearOverlay()
        {
            ClearOverlay(true);
        }

        private static void ClearOverlay(bool report)
        {
            List<IntPtr> windows = FindTargetWindows();
            int cleared = 0;
            string firstError = null;
            foreach (IntPtr hwnd in windows)
            {
                try
                {
                    taskbar.SetOverlayIcon(hwnd, IntPtr.Zero, null);
                    cleared++;
                }
                catch (Exception ex)
                {
                    if (firstError == null) firstError = Describe(ex);
                }
            }
            if (report) Reply(firstError == null, "none", 0, cleared, firstError);
        }

        private static void SetOverlay(string colorName, int count)
        {
            if (colorName != "orange" && colorName != "green")
            {
                Reply(false, colorName, count, 0, "unsupported color");
                return;
            }
            List<IntPtr> windows = FindTargetWindows();
            if (windows.Count == 0)
            {
                Reply(false, colorName, count, 0, "no visible DSH window found (target=" + targetPath + ", visibleTitled=" + lastVisibleTitled.ToString(CultureInfo.InvariantCulture) + ", matched=" + lastMatched.ToString(CultureInfo.InvariantCulture) + ")");
                return;
            }

            string key = count > 99 ? "100" : count.ToString(CultureInfo.InvariantCulture);
            string iconPath = Path.Combine(iconRoot, colorName, key + ".ico");
            if (!File.Exists(iconPath))
            {
                Reply(false, colorName, count, 0, "icon asset missing: " + iconPath);
                return;
            }
            IntPtr icon = LoadImage(IntPtr.Zero, iconPath, IMAGE_ICON, 32, 32, LR_LOADFROMFILE);
            if (icon == IntPtr.Zero)
            {
                Reply(false, colorName, count, 0, "LoadImage failed win32=" + Marshal.GetLastWin32Error().ToString(CultureInfo.InvariantCulture) + " path=" + iconPath);
                return;
            }
            keptIcons.Add(icon);
            string shown = count > 99 ? "99+" : count.ToString(CultureInfo.InvariantCulture);
            string description = colorName == "orange"
                ? (count == 1 ? "DSH: 1 task needs your confirmation" : "DSH: " + shown + " tasks need your confirmation")
                : (count == 1 ? "DSH: 1 task completed" : "DSH: " + shown + " tasks completed");
            int applied = 0;
            string firstError = null;
            foreach (IntPtr hwnd in windows)
            {
                try
                {
                    taskbar.SetOverlayIcon(hwnd, icon, description);
                    applied++;
                }
                catch (Exception ex)
                {
                    if (firstError == null) firstError = Describe(ex);
                }
            }
            Reply(firstError == null && applied > 0, colorName, count, applied, firstError);
        }
    }
}
