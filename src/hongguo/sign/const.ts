/**
 * 签名常量，对应 `internal/protocol/sign/const.go`、`playback*.go`。
 *
 * 这些值是公开的线格式材料（App 身份、SDK 版本、轮常量表），不是设备凭据；
 * x-medusa 的设备字段由请求本身陈述的型号与 device_id 派生。
 */
import type { Bytes } from "./prim";
import { hexDecode } from "./prim";

/** 公开应用身份（com.phoenix.read 7.3.9.32 / 7.4.5.32）。 */
export const APP_ID = "8662";
export const PACKAGE_NAME = "com.phoenix.read";
export const VERSION_CODE = "73932";

/** x-medusa 与 x-gorgon 共用的 SDK 版本。 */
export const MEDUSA_V5_VERSION = 5;
export const MEDUSA_V5_SDK_VERSION = "v04.10.03-ml-android";
export const MEDUSA_V5_SDK_CODE = 0x040a0300;
export const MEDUSA_V5_ENV_VERSION = "v04.10.03.04-bugfix";
export const MEDUSA_V5_PACKED_HEAD = 0xca;

/** 播放协议 v04.10.03 的 license 与线格式常量。 */
export const PLAYBACK_V5_LICENSE = "646637794";

/** x-medusa 里 SDK 无法取值的字段带的占位符。 */
export const NOT_SET = "!notset!";
export const NO_PERM = "!noperm!";
export const NO_PERM_INT = -888888;
export const UNSET_INT = -999999;

/** 设备安装时间的锚点：2026-11-23 13:33 UTC（抓包当天）。 */
export const MEDUSA_INSTALL_ANCHOR = 1795440816000;

/** x-medusa 消息字段 10：模拟器与真机两种布局。 */
export const MEDUSA_EMULATOR_FLAGS: Bytes = new Uint8Array([
  0x08, 0, 0, 0, 0, 0, 0, 0,
]);
export const MEDUSA_DEVICE_FLAGS: Bytes = new Uint8Array([
  0x04, 0x05, 0, 0, 0, 0, 0, 0,
]);

/** 消息字段 21：真机 369，模拟器 377（377 会被播放接口回空体）。 */
export const MEDUSA_DEVICE_STATUS = 369;
export const MEDUSA_EMULATOR_STATUS = 377;

/** x-argus / x-ladon（播放取链）的公开常量。 */
export const PLAYBACK_LICENSE_ID = "1611921764";

export const PLAYBACK_V5_MAGIC: Bytes = hexDecode(
  "2d4b4fca49750d433fb5ae2c226dcc56",
);
export const PLAYBACK_V5_SIGN_KEY: Bytes = hexDecode(
  "b23c2a470a20d105dc3f8c4438f8272ed46d6c89ffdcdedd5108698d26e9489d",
);
export const PLAYBACK_V5_SBOX: Bytes = hexDecode(
  "53290fe9e51f316f90f74a7e034d367784ab49237cd0135cdc632c322fd3be0e2624a417ecd9151a7ff64f60730a87f9445ec6ada2f865d22b696c4188f24c0df37b75510b939f6bc2fe6883e68bc8c722181ba0bdb08c9871b50c9a16b46eea8eed20ba4b8a14e0fcf1468dbbef05a93e5a9d7dcf06898635c1fd99f5de287a80c594daaab19b6279fbd75070cb52eb2555c456e39e7839853874e2f0013ac0b64742d8ca10e4b79c955de8b843ce4ed464a6a72ed508091c92e7b3eedd1e1dd12afac321618fa3d65f9167c982f43d66a53c6a1997585b346dbf9672ff37cdbc073b2dae11453304df00815476b2a13fccdb30b957a8acafe1274002485912" +
    "38922563e36406d37a24100b7902a028044e218453c2a399199c9d13dc40c55ba67e502273850ebdc1a2e2188b8f2d9e3cb909b8c46a2a9f4a6dd93007eafa65b7b3a881aa908cc74f0ad76bbbb58617c37012ca05a469fd44e62eecf1e4272ce860c0ae5eadf99b20d8f0234174006f3f110d7657d01645d4eff8f71471cbfe1cb2f52648727bf3c9de55153e031b4d61757db63dbf7782eeafe9018a8891362fb14759ac32bab03b349aeb5a377c5156be4c8dfbe13a684bda39cf836697c894545fe0f2491acea9fc6252f4ff1e0fe72bd2df6e67a7f635e5bcc6d1a5dd951d89960887a18eb40c785cdb1f80ed42299333ab98cdd67f316cd54346585dcc" +
    "d759fb722789b08807cc0fda293f7e5e1819bb0353517020b31d3d00374952bea2c421e862040a9ec892a05b266b7a0d0cc316f483b81af39715657ffe32ad8de0c13077646035236ee5363e5f900e9a7cf850a81cd9960b6df73317226f99eaa6fff15cec34acb98246639b918ab2851466a7cdfc4ad1b52c2ae95a58d3734e47ddd5b7560193f644ef9c408b7dee39b4d6aabf4de761e3252d4c7ba3843187745d55e6a5db05d42b45caed43c0c5d0b64bfa9d94a4a9d8f2f0e1a108dcfd288fd2bc1fc7bd675412138169cb09249875ba3b68cfb11180afae104fc9789571c6dfce02413886796ae21e3c488cc21b9f423a066c2eabf98e2fdeeb5776e4f5" +
    "d09a515ba58cbbab3e37b09fd4f6d9244df80512e84cd7956be301cf64f1429d58577cc241f3a2c655144f81aaf95a4e108da894b38970561ae9002619fbbac91fa922ed202bfc62cb08e0de2a7f3631435f8b47c8a3c563b4db4071ce74c46da6fa696a9e282d1e825d663b93bfd56c48dce1884bb10fccea063929f746443fd830a4232e53da21a1f2d1bdfebc3a02c10a1b8ad31d04fd616590d272ac737e98eb33af60528716bee78ec0ee8699031177277d9cff32542c67caf5f44591681335ae0e178f3409a7803db83892dde5b9b7f0c750e24aef077badd678a09b850b84ec1597e4963cb5e675df1c0d6fb618496ecd76c35c798325590c2fb27a5e",
);

export const ARGUS_SIGN_KEY: Bytes = hexDecode(
  "fc78e0a9657a0c748ce51559903ccf03510e51d3cff232d71343e88a321c5304",
);
export const ARGUS_AES_KEY: Bytes = hexDecode(
  "d31e3718288a1027baab59f146a09a9c",
);
export const ARGUS_AES_IV: Bytes = hexDecode(
  "ea180a0336ed352fcd24e4d50018ae54",
);
export const ARGUS_MASK: Bytes = new Uint8Array([
  0xf2, 0xf7, 0xfc, 0xff, 0xf2, 0xf7, 0xfc, 0xff,
]);
export const ARGUS_TAIL: Bytes = new Uint8Array([
  0xea, 0xfb, 0x2c, 0xfe, 0x85, 0x68, 0x51, 0x91, 0x54,
]);
