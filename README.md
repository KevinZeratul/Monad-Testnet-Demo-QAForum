# Monad QAForum MVP

一个适合 Solidity 入门展示的链上问答系统。用户可以连接钱包、发布问题、提交回答，题主可以采纳一个回答。

## 系统结构

```text
浏览器 + 钱包
      |
      | ethers.js 读写
      v
QAForum.sol（Monad Testnet）
      |
      +-- questions: 问题数据
      +-- answers: 回答数据
      +-- events: 创建/采纳记录
```

- `contracts/QAForum.sol`：合约及链上业务规则。
- `test/QAForum.js`：合约单元测试。
- `scripts/deploy.js`：部署合约，并自动把地址和 ABI 写给前端。
- `frontend/`：React + Vite + ethers 前端。

## 你需要先理解的概念

1. `msg.sender` 是当前交易的发起地址。合约用它记录作者，并判断谁有权采纳回答。
2. `mapping` 类似键值表，但不能直接遍历。因此合约使用递增 ID，并为每个问题额外保存回答 ID 数组。
3. `view` 函数只读取数据，不发交易，也不消耗用户 Gas；发布、回答、采纳会修改链上状态，需要钱包签名和 Gas。
4. `event` 是交易日志，方便前端或索引服务监听链上变化。本 MVP 刷新后直接读取合约，事件为后续扩展保留。
5. `revert` 会终止不合法的交易。本合约用自定义 error 检查空内容、越权采纳、重复采纳等情况，比错误字符串更省 Gas。
6. 链上数据公开且难以删除，不要提交私钥、手机号等隐私。长文本直接上链也较贵，正式产品通常只存 IPFS/Arweave 内容哈希。

## 1. 安装与测试

需要 Node.js 20 或 22 LTS。较新的 Node 版本可能能运行，但 Hardhat 会给出兼容性警告。

```bash
npm install
npm --prefix frontend install
npm test
```

测试覆盖：创建问题、添加回答、题主权限、跨问题采纳、重复采纳和非法输入。

## 2. 本地运行完整系统

打开三个终端。

终端 A，启动本地区块链（保持运行）：

```bash
npm run node
```

终端 B，部署到本地链：

```bash
npm run deploy:local
```

部署脚本会自动更新 `frontend/src/contracts/QAForum.json`。每次重启本地链后都要重新部署。

终端 C，启动前端：

```bash
npm run frontend:dev
```

将 Hardhat 节点输出的任一测试账户私钥导入 MetaMask。测试私钥只用于本地，绝不能用于主网或存放真实资产。

## 3. 部署到 Monad Testnet

### 准备钱包和测试币

1. 在 MetaMask 或 Rabby 创建一个专门用于开发的新账户。
2. 从 Monad 官方测试币 Faucet 获取少量测试 MON。
3. 复制 `.env.example` 为 `.env`，填写该开发账户私钥：

```dotenv
PRIVATE_KEY=不要带0x前缀的私钥
MONAD_TESTNET_RPC_URL=https://testnet-rpc.monad.xyz
```

`.env` 已被 Git 忽略。不要截图、分享或提交私钥。

### 编译和部署

```bash
npm run compile
npm run deploy:monad
npm run frontend:dev
```

部署成功会打印合约地址，并更新前端配置。钱包连接时，前端会请求切换到 Monad Testnet（chain ID `10143`）。

若需要手工添加网络：

| 配置 | 值 |
| --- | --- |
| Network name | Monad Testnet |
| RPC URL | `https://testnet-rpc.monad.xyz` |
| Chain ID | `10143` |
| Currency symbol | `MON` |
| Explorer | `https://testnet.monadexplorer.com` |

## 常用命令

| 命令 | 用途 |
| --- | --- |
| `npm run compile` | 编译 Solidity 并生成 ABI |
| `npm test` | 在临时 Hardhat 链运行测试 |
| `npm run node` | 启动持久的本地开发链 |
| `npm run deploy:local` | 部署到本地链 |
| `npm run deploy:monad` | 部署到 Monad Testnet |
| `npm run frontend:dev` | 启动前端开发服务器 |
| `npm run frontend:build` | 检查并构建生产前端 |

## MVP 边界与下一步

当前版本刻意不包含登录系统、代币奖励、点赞、编辑、分页和内容审核。下一步比较合理的是把正文迁移到 IPFS，只在合约中保存内容哈希；问题较多后，应使用事件索引器（例如 The Graph）替代逐条 RPC 查询。
