/// 登录页一次性预填通道（切换账号时使用，读取后即清空）
class LoginPrefill {
  static String? _server;
  static String? _username;
  static String? _password;

  static void set(String server, String username, String password) {
    _server = server;
    _username = username;
    _password = password;
  }

  static Map<String, String?> consume() {
    final m = {
      'serverUrl': _server,
      'username': _username,
      'password': _password,
    };
    _server = null;
    _username = null;
    _password = null;
    return m;
  }
}
