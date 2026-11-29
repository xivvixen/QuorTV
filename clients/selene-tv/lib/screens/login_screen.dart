import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:http/http.dart' as http;
import 'dart:convert';
import 'dart:io' show Platform;
import '../services/api_service.dart';
import '../services/user_data_service.dart';
import '../services/login_prefill.dart';
import '../utils/device_utils.dart';
import '../utils/dpad_utils.dart';
import '../utils/font_utils.dart';
import '../widgets/tv_focusable.dart';
import '../widgets/windows_title_bar.dart';
import 'home_screen.dart';

class LoginScreen extends StatefulWidget {
  const LoginScreen({super.key});

  @override
  State<LoginScreen> createState() => _LoginScreenState();
}

class _LoginScreenState extends State<LoginScreen> {
  final _formKey = GlobalKey<FormState>();
  final _urlController = TextEditingController();
  final _usernameController = TextEditingController();
  final _passwordController = TextEditingController();
  final _urlFocusNode = FocusNode();
  final _usernameFocusNode = FocusNode();
  final _passwordFocusNode = FocusNode();
  final _loginButtonFocusNode = FocusNode();
  bool _isPasswordVisible = false;
  bool _isLoading = false;
  bool _isFormValid = false;

  void _onFocusChanged() {
    if (mounted) setState(() {});
  }

  @override
  void initState() {
    super.initState();
    _urlController.addListener(_validateForm);
    _usernameController.addListener(_validateForm);
    _passwordController.addListener(_validateForm);
    _urlFocusNode.addListener(_onFocusChanged);
    _usernameFocusNode.addListener(_onFocusChanged);
    _passwordFocusNode.addListener(_onFocusChanged);
    _loginButtonFocusNode.addListener(_onFocusChanged);
    _loadSavedUserData();
  }

  void _loadSavedUserData() async {
    final userData = await UserDataService.getAllUserData();
    bool hasData = false;

    if (userData['serverUrl'] != null) {
      _urlController.text = userData['serverUrl']!;
      hasData = true;
    }
    if (userData['username'] != null) {
      _usernameController.text = userData['username']!;
      hasData = true;
    }
    if (userData['password'] != null) {
      _passwordController.text = userData['password']!;

    // 切换账号入口跳来时带一次性预填
    final prefill = LoginPrefill.consume();
    final pfServer = prefill['serverUrl'];
    final pfUser = prefill['username'];
    final pfPass = prefill['password'];
    if (pfServer != null && pfServer.isNotEmpty) {
      _urlController.text = pfServer;
    }
    if (pfUser != null && pfUser.isNotEmpty) {
      _usernameController.text = pfUser;
    }
    if (pfPass != null && pfPass.isNotEmpty) {
      _passwordController.text = pfPass;
    }
      hasData = true;
    }

    // 如果有数据被加载，更新UI状态
    if (hasData && mounted) {
      setState(() {
        // 触发表单验证
        _validateForm();
      });
    }
  }

  @override
  void dispose() {
    _urlController.dispose();
    _usernameController.dispose();
    _passwordController.dispose();
    _urlFocusNode.dispose();
    _usernameFocusNode.dispose();
    _passwordFocusNode.dispose();
    _loginButtonFocusNode.dispose();
    super.dispose();
  }

  KeyEventResult _handleFieldDpad(
    KeyEvent event, {
    FocusNode? prev,
    FocusNode? next,
  }) {
    if (event is KeyDownEvent) {
      if (DpadUtils.isDownKey(event.logicalKey) && next != null) {
        next.requestFocus();
        return KeyEventResult.handled;
      }
      if (DpadUtils.isUpKey(event.logicalKey) && prev != null) {
        prev.requestFocus();
        return KeyEventResult.handled;
      }
    }
    return KeyEventResult.ignored;
  }

  Widget _wrapFocusedField({
    required FocusNode focusNode,
    required FocusNode? prev,
    required FocusNode? next,
    required Widget child,
  }) {
    final bool focused = focusNode.hasFocus;
    return Focus(
      canRequestFocus: false,
      onKeyEvent: (_, event) => _handleFieldDpad(event, prev: prev, next: next),
      child: AnimatedContainer(
        duration: const Duration(milliseconds: 140),
        decoration: BoxDecoration(
          borderRadius: BorderRadius.circular(14),
          boxShadow: focused
              ? [
                  BoxShadow(
                    color: const Color(0xFF27AE60).withValues(alpha: 0.35),
                    blurRadius: 14,
                    spreadRadius: 1,
                  ),
                ]
              : null,
        ),
        child: child,
      ),
    );
  }

  void _validateForm() {
    setState(() {
      _isFormValid = _urlController.text.isNotEmpty &&
          _usernameController.text.isNotEmpty &&
          _passwordController.text.isNotEmpty;
    });
  }

  String _processUrl(String url) {
    // 去除尾部斜杠
    String processedUrl = url.trim();
    if (processedUrl.endsWith('/')) {
      processedUrl = processedUrl.substring(0, processedUrl.length - 1);
    }
    return processedUrl;
  }

  void _showSwitchAccountDialog() {
    showDialog(
      context: context,
      builder: (ctx) => FutureBuilder<List<Map<String, dynamic>>>(
        future: UserDataService.listAccounts(),
        builder: (ctx2, snap) {
          final accounts = snap.data ?? const [];
          return AlertDialog(
            title: const Text('切换账号'),
            content: SizedBox(
              width: 420,
              child: accounts.isEmpty
                  ? const Padding(
                      padding: EdgeInsets.all(24),
                      child: Center(child: Text('暂无已记住的账号')),
                    )
                  : ListView.separated(
                      shrinkWrap: true,
                      itemCount: accounts.length,
                      separatorBuilder: (_, __) => const SizedBox(height: 8),
                      itemBuilder: (_, i) {
                        final a = accounts[i];
                        final server = (a['serverUrl'] ?? '').toString();
                        final name = (a['username'] ?? '').toString();
                        final pwd = a['password']?.toString() ?? '';
                        return TvFocusable(
                          borderRadius: BorderRadius.circular(10),
                          onPressed: () async {
                            Navigator.pop(ctx);
                            if (pwd.isNotEmpty) {
                              final res = await ApiService.loginToServer(
                                serverUrl: server,
                                username: name,
                                password: pwd,
                              );
                              if (!mounted) return;
                              if (res['success'] == true) {
                                UserDataService.setOfflineMode(false);
                                Navigator.of(context).pushAndRemoveUntil(
                                  MaterialPageRoute(
                                      builder: (_) => const HomeScreen()),
                                  (route) => false,
                                );
                              } else {
                                _gotoLoginPrefill(server, name, '');
                              }
                            } else {
                              _gotoLoginPrefill(server, name, '');
                            }
                          },
                          child: ListTile(
                            dense: true,
                            leading: CircleAvatar(
                              child: Text(
                                  name.isNotEmpty ? name[0].toUpperCase() : '?'),
                            ),
                            title: Text(name),
                            subtitle: Text(
                              server +
                                  (pwd.isNotEmpty ? ' · 已存密码' : ' · 需输入密码'),
                              maxLines: 1,
                              overflow: TextOverflow.ellipsis,
                            ),
                          ),
                        );
                      },
                    ),
            ),
            actions: [
              TextButton(
                onPressed: () => Navigator.pop(ctx),
                child: const Text('关闭'),
              ),
            ],
          );
        },
      ),
    );
  }

  void _gotoLoginPrefill(String server, String username, String password) {
    LoginPrefill.set(server, username, password);
    _urlController.text = server;
    _usernameController.text = username;
    if (password.isNotEmpty) _passwordController.text = password;
    setState(() {});
  }

  String _parseCookies(http.Response response) {
    // 解析 Set-Cookie 头部
    List<String> cookies = [];

    // 获取所有 Set-Cookie 头部
    final setCookieHeaders = response.headers['set-cookie'];
    if (setCookieHeaders != null) {
      // HTTP 头部通常是 String 类型
      final cookieParts = setCookieHeaders.split(';');
      if (cookieParts.isNotEmpty) {
        cookies.add(cookieParts[0].trim());
      }
    }

    return cookies.join('; ');
  }

  void _showToast(String message, Color backgroundColor) {
    ScaffoldMessenger.of(context).showSnackBar(
      SnackBar(
        content: Text(
          message,
          style: FontUtils.poppins(
            color: Colors.white,
            fontSize: 14,
          ),
        ),
        backgroundColor: backgroundColor,
        behavior: SnackBarBehavior.floating,
        shape: RoundedRectangleBorder(
          borderRadius: BorderRadius.circular(8),
        ),
        margin: const EdgeInsets.all(16),
        duration: const Duration(seconds: 3),
      ),
    );
  }

  void _handleLogin() async {
    if (_formKey.currentState!.validate() && _isFormValid) {
      setState(() {
        _isLoading = true;
      });

      try {
        // 处理 URL
        String baseUrl = _processUrl(_urlController.text);
        String loginUrl = '$baseUrl/api/login';

        // 发送登录请求
        final response = await http.post(
          Uri.parse(loginUrl),
          headers: {
            'Content-Type': 'application/json',
          },
          body: json.encode({
            'username': _usernameController.text,
            'password': _passwordController.text,
          }),
        );

        setState(() {
          _isLoading = false;
        });

        // 根据状态码显示不同的消息
        switch (response.statusCode) {
          case 200:
            // 解析并保存 cookies
            String cookies = _parseCookies(response);

            // 保存用户数据
            await UserDataService.saveUserData(
              serverUrl: baseUrl,
              username: _usernameController.text,
              password: _passwordController.text,
              cookies: cookies,
            );
            // 登录记忆：登记到多账号簿（供切换账号/离线续用）
            final remember = await UserDataService.getRememberPassword();
            await UserDataService.upsertAccount(
              serverUrl: baseUrl,
              username: _usernameController.text,
              password: _passwordController.text,
              rememberPassword: remember,
            );
            UserDataService.setOfflineMode(false);

            _showToast('登录成功！', const Color(0xFF27ae60));

            // 跳转到首页
            Navigator.of(context).pushReplacement(
              MaterialPageRoute(builder: (context) => const HomeScreen()),
            );
            break;
          case 401:
            _showToast('用户名或密码错误', const Color(0xFFe74c3c));
            break;
          case 500:
            _showToast('服务器错误', const Color(0xFFe74c3c));
            break;
          default:
            _showToast('网络异常', const Color(0xFFe74c3c));
        }
      } catch (e) {
        setState(() {
          _isLoading = false;
        });
        _showToast('网络异常', const Color(0xFFe74c3c));
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    final isTablet = DeviceUtils.isTablet(context);

    return Scaffold(
      body: Container(
        decoration: const BoxDecoration(
          gradient: LinearGradient(
            begin: Alignment.topCenter,
            end: Alignment.bottomCenter,
            colors: [
              Color(0xFFe6f3fb), // #e6f3fb 0%
              Color(0xFFeaf3f7), // #eaf3f7 18%
              Color(0xFFf7f7f3), // #f7f7f3 38%
              Color(0xFFe9ecef), // #e9ecef 60%
              Color(0xFFdbe3ea), // #dbe3ea 80%
              Color(0xFFd3dde6), // #d3dde6 100%
            ],
            stops: [0.0, 0.18, 0.38, 0.60, 0.80, 1.0],
          ),
        ),
        child: Column(
          children: [
            // Windows 自定义标题栏（透明背景）
            if (Platform.isWindows) const WindowsTitleBar(forceBlack: true),
            // 主要内容
            Expanded(
              child: SafeArea(
                child: Center(
                  child: SingleChildScrollView(
                    padding: EdgeInsets.symmetric(
                      horizontal: isTablet ? 0 : 32.0,
                      vertical: 24.0,
                    ),
                    child: _buildTabletLayout(),
                  ),
                ),
              ),
            ),
          ],
        ),
      ),
    );
  }

  // 平板端布局（与手机端风格一致，只是限制宽度）
  Widget _buildTabletLayout() {
    return Container(
      constraints: const BoxConstraints(maxWidth: 480),
      padding: const EdgeInsets.symmetric(horizontal: 32.0),
      child: Column(
        mainAxisAlignment: MainAxisAlignment.center,
        children: [
          // Selene 标题
          Text(
            'Selene',
            style: FontUtils.sourceCodePro(
              fontSize: 42,
              fontWeight: FontWeight.w400,
              color: const Color(0xFF2c3e50),
              letterSpacing: 1.5,
            ),
          ),
          const SizedBox(height: 40),

          // 登录表单 - 无边框设计
          Form(
            key: _formKey,
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                // URL 输入框
                _wrapFocusedField(
                  focusNode: _urlFocusNode,
                  prev: null,
                  next: _usernameFocusNode,
                  child: TextFormField(
                    controller: _urlController,
                    focusNode: _urlFocusNode,
                    autofocus: true,
                    textInputAction: TextInputAction.next,
                    onFieldSubmitted: (_) =>
                        _usernameFocusNode.requestFocus(),
                    style: FontUtils.poppins(
                      fontSize: 16,
                      color: const Color(0xFF2c3e50),
                    ),
                    decoration: InputDecoration(
                      labelText: '服务器地址',
                      labelStyle: FontUtils.poppins(
                        color: _urlFocusNode.hasFocus
                            ? const Color(0xFF27AE60)
                            : const Color(0xFF7f8c8d),
                        fontSize: 14,
                        fontWeight: _urlFocusNode.hasFocus
                            ? FontWeight.w600
                            : FontWeight.w400,
                      ),
                      hintText: 'https://example.com',
                      hintStyle: FontUtils.poppins(
                        color: const Color(0xFFbdc3c7),
                        fontSize: 16,
                      ),
                      prefixIcon: Icon(
                        Icons.link,
                        color: _urlFocusNode.hasFocus
                            ? const Color(0xFF27AE60)
                            : const Color(0xFF7f8c8d),
                        size: 20,
                      ),
                      border: OutlineInputBorder(
                        borderRadius: BorderRadius.circular(12),
                        borderSide: BorderSide.none,
                      ),
                      enabledBorder: OutlineInputBorder(
                        borderRadius: BorderRadius.circular(12),
                        borderSide: const BorderSide(
                          color: Color(0x332c3e50),
                          width: 1,
                        ),
                      ),
                      focusedBorder: OutlineInputBorder(
                        borderRadius: BorderRadius.circular(12),
                        borderSide: const BorderSide(
                          color: Color(0xFF27AE60),
                          width: 3,
                        ),
                      ),
                      filled: true,
                      fillColor: _urlFocusNode.hasFocus
                          ? Colors.white.withValues(alpha: 0.92)
                          : Colors.white.withOpacity(0.6),
                      contentPadding: const EdgeInsets.symmetric(
                        horizontal: 20,
                        vertical: 18,
                      ),
                    ),
                    validator: (value) {
                      if (value == null || value.isEmpty) {
                        return '请输入服务器地址';
                      }
                      final uri = Uri.tryParse(value);
                      if (uri == null || uri.scheme.isEmpty || uri.host.isEmpty) {
                        return '请输入有效的URL地址';
                      }
                      return null;
                    },
                  ),
                ),
                const SizedBox(height: 20),

                // 用户名输入框
                _wrapFocusedField(
                  focusNode: _usernameFocusNode,
                  prev: _urlFocusNode,
                  next: _passwordFocusNode,
                  child: TextFormField(
                    controller: _usernameController,
                    focusNode: _usernameFocusNode,
                    textInputAction: TextInputAction.next,
                    onFieldSubmitted: (_) =>
                        _passwordFocusNode.requestFocus(),
                    style: FontUtils.poppins(
                      fontSize: 16,
                      color: const Color(0xFF2c3e50),
                    ),
                    decoration: InputDecoration(
                      labelText: '用户名',
                      labelStyle: FontUtils.poppins(
                        color: _usernameFocusNode.hasFocus
                            ? const Color(0xFF27AE60)
                            : const Color(0xFF7f8c8d),
                        fontSize: 14,
                        fontWeight: _usernameFocusNode.hasFocus
                            ? FontWeight.w600
                            : FontWeight.w400,
                      ),
                      hintText: '请输入用户名',
                      hintStyle: FontUtils.poppins(
                        color: const Color(0xFFbdc3c7),
                        fontSize: 16,
                      ),
                      prefixIcon: Icon(
                        Icons.person,
                        color: _usernameFocusNode.hasFocus
                            ? const Color(0xFF27AE60)
                            : const Color(0xFF7f8c8d),
                        size: 20,
                      ),
                      border: OutlineInputBorder(
                        borderRadius: BorderRadius.circular(12),
                        borderSide: BorderSide.none,
                      ),
                      enabledBorder: OutlineInputBorder(
                        borderRadius: BorderRadius.circular(12),
                        borderSide: const BorderSide(
                          color: Color(0x332c3e50),
                          width: 1,
                        ),
                      ),
                      focusedBorder: OutlineInputBorder(
                        borderRadius: BorderRadius.circular(12),
                        borderSide: const BorderSide(
                          color: Color(0xFF27AE60),
                          width: 3,
                        ),
                      ),
                      filled: true,
                      fillColor: _usernameFocusNode.hasFocus
                          ? Colors.white.withValues(alpha: 0.92)
                          : Colors.white.withOpacity(0.6),
                      contentPadding: const EdgeInsets.symmetric(
                        horizontal: 20,
                        vertical: 18,
                      ),
                    ),
                    validator: (value) {
                      if (value == null || value.isEmpty) {
                        return '请输入用户名';
                      }
                      return null;
                    },
                  ),
                ),
                const SizedBox(height: 20),

                // 密码输入框
                _wrapFocusedField(
                  focusNode: _passwordFocusNode,
                  prev: _usernameFocusNode,
                  next: _loginButtonFocusNode,
                  child: TextFormField(
                    controller: _passwordController,
                    focusNode: _passwordFocusNode,
                    obscureText: !_isPasswordVisible,
                    textInputAction: TextInputAction.done,
                    onFieldSubmitted: (_) => _handleLogin(),
                    style: FontUtils.poppins(
                      fontSize: 16,
                      color: const Color(0xFF2c3e50),
                    ),
                    decoration: InputDecoration(
                      labelText: '密码',
                      labelStyle: FontUtils.poppins(
                        color: _passwordFocusNode.hasFocus
                            ? const Color(0xFF27AE60)
                            : const Color(0xFF7f8c8d),
                        fontSize: 14,
                        fontWeight: _passwordFocusNode.hasFocus
                            ? FontWeight.w600
                            : FontWeight.w400,
                      ),
                      hintText: '请输入密码',
                      hintStyle: FontUtils.poppins(
                        color: const Color(0xFFbdc3c7),
                        fontSize: 16,
                      ),
                      prefixIcon: Icon(
                        Icons.lock,
                        color: _passwordFocusNode.hasFocus
                            ? const Color(0xFF27AE60)
                            : const Color(0xFF7f8c8d),
                        size: 20,
                      ),
                      suffixIcon: ExcludeFocus(
                        child: IconButton(
                          icon: Icon(
                            _isPasswordVisible
                                ? Icons.visibility
                                : Icons.visibility_off,
                            color: const Color(0xFF7f8c8d),
                            size: 20,
                          ),
                          onPressed: () {
                            setState(() {
                              _isPasswordVisible = !_isPasswordVisible;
                            });
                          },
                        ),
                      ),
                      border: OutlineInputBorder(
                        borderRadius: BorderRadius.circular(12),
                        borderSide: BorderSide.none,
                      ),
                      enabledBorder: OutlineInputBorder(
                        borderRadius: BorderRadius.circular(12),
                        borderSide: const BorderSide(
                          color: Color(0x332c3e50),
                          width: 1,
                        ),
                      ),
                      focusedBorder: OutlineInputBorder(
                        borderRadius: BorderRadius.circular(12),
                        borderSide: const BorderSide(
                          color: Color(0xFF27AE60),
                          width: 3,
                        ),
                      ),
                      filled: true,
                      fillColor: _passwordFocusNode.hasFocus
                          ? Colors.white.withValues(alpha: 0.92)
                          : Colors.white.withOpacity(0.6),
                      contentPadding: const EdgeInsets.symmetric(
                        horizontal: 20,
                        vertical: 18,
                      ),
                    ),
                    validator: (value) {
                      if (value == null || value.isEmpty) {
                        return '请输入密码';
                      }
                      return null;
                    },
                  ),
                ),
                const SizedBox(height: 32),

                // 切换已记住的账号（离线启动/多账号切换入口）
                TvFocusable(
                  borderRadius: BorderRadius.circular(10),
                  onPressed: _showSwitchAccountDialog,
                  child: Padding(
                    padding:
                        const EdgeInsets.symmetric(vertical: 8, horizontal: 16),
                    child: Text(
                      '切换已记住的账号',
                      style: TextStyle(
                        color: Theme.of(context).colorScheme.primary,
                        fontWeight: FontWeight.w600,
                      ),
                    ),
                  ),
                ),
                const SizedBox(height: 8),

                // 登录按钮
                Focus(
                  canRequestFocus: false,
                  onKeyEvent: (_, event) => _handleFieldDpad(
                    event,
                    prev: _passwordFocusNode,
                    next: null,
                  ),
                  child: TvFocusable(
                    focusNode: _loginButtonFocusNode,
                    borderRadius: BorderRadius.circular(12),
                    focusScale: 1.02,
                    onPressed: _isLoading
                        ? null
                        : () {
                            if (_isFormValid) {
                              _handleLogin();
                            } else {
                              _formKey.currentState?.validate();
                            }
                          },
                    child: Container(
                      width: double.infinity,
                      padding: const EdgeInsets.symmetric(vertical: 18),
                      decoration: BoxDecoration(
                        color: _isFormValid && !_isLoading
                            ? const Color(0xFF2c3e50)
                            : const Color(0xFFbdc3c7),
                        borderRadius: BorderRadius.circular(12),
                      ),
                      alignment: Alignment.center,
                      child: _isLoading
                          ? Row(
                              mainAxisAlignment: MainAxisAlignment.center,
                              children: [
                                const SizedBox(
                                  height: 18,
                                  width: 18,
                                  child: CircularProgressIndicator(
                                    strokeWidth: 2,
                                    valueColor: AlwaysStoppedAnimation<Color>(
                                      Colors.white,
                                    ),
                                  ),
                                ),
                                const SizedBox(width: 12),
                                Text(
                                  '登录中...',
                                  style: FontUtils.poppins(
                                    fontSize: 16,
                                    fontWeight: FontWeight.w500,
                                    color: Colors.white,
                                  ),
                                ),
                              ],
                            )
                          : Text(
                              '登录',
                              style: FontUtils.poppins(
                                fontSize: 16,
                                fontWeight: FontWeight.w500,
                                color: _isFormValid && !_isLoading
                                    ? Colors.white
                                    : const Color(0xFF7f8c8d),
                                letterSpacing: 1.0,
                              ),
                            ),
                    ),
                  ),
                ),
              ],
            ),
          ),
        ],
      ),
    );
  }
}
