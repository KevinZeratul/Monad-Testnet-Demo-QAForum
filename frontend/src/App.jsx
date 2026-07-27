import React, { useCallback, useEffect, useMemo, useState } from "react";
import { ethers } from "ethers";
import {
  Check, CircleAlert, Clock3, Coins, LockKeyhole, LoaderCircle,
  MessageCircle, Plus, RefreshCw, Settings2, Wallet, XCircle,
} from "lucide-react";
import deployment from "./contracts/QAForum.json";

const NETWORKS = {
  10143: {
    name: "Monad Testnet", hexChainId: "0x279f", rpcUrl: "https://testnet-rpc.monad.xyz",
    explorerUrl: "https://testnet.monadexplorer.com", currency: { name: "MON", symbol: "MON", decimals: 18 },
  },
  31337: {
    name: "Hardhat Local", hexChainId: "0x7a69", rpcUrl: "http://127.0.0.1:8545",
    explorerUrl: "", currency: { name: "ETH", symbol: "ETH", decimals: 18 },
  },
};

const STATUS = ["Open", "Sealed", "Withdrawn"];
const PAGE_SIZE = 10;
const shortAddress = (address) => address ? `${address.slice(0, 6)}...${address.slice(-4)}` : "";
const formatMon = (value) => Number(ethers.formatEther(value || 0n)).toFixed(4).replace(/\.0+$/, "");
const formatTime = (timestamp) => new Intl.DateTimeFormat("zh-CN", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }).format(new Date(Number(timestamp) * 1000));
const bytesLength = (text) => new TextEncoder().encode(text).length;

function readableError(error) {
  if (error?.code === 4001 || error?.code === "ACTION_REJECTED") return "你取消了钱包操作";
  if (error?.code === "INSUFFICIENT_FUNDS") return "账户余额不足，无法支付 Gas 或合约费用";
  const reason = error?.reason || "";
  if (reason.includes("ContentTooShort")) return "回答内容不足最低字节要求，请写更详细的回答";
  if (reason.includes("AlreadyAnswered")) return "你已在此问题下提交过候选回答；采纳后可在讨论区多次发言";
  if (reason.includes("AskerCannotAnswer")) return "题主不能提交候选回答；请解锁并采纳其他用户的回答";
  if (reason === "QuestionExpired") return "问题已过期，无法提交回答";
  if (reason === "QuestionNotOpen") return "问题已关闭，无法提交回答";
  if (reason === "EmptyContent") return "内容不能为空";
  if (reason === "ContentTooLong") return "内容超过最大字节限制";
  const msg = error?.shortMessage || reason || error?.message || "";
  if (!msg || msg.includes("could not decode result data") || msg.includes("missing revert data") || msg.includes("unknown custom error")) {
    if (error?.data && error.data !== "0x") {
      if (error.data.includes("c7907382")) return "回答内容不足最低字节要求（至少 30 bytes），请写更详细的回答";
      if (error.data.includes("dc1a1b7d")) return "你已在此问题下提交过候选回答；采纳后可在讨论区多次发言";
      if (error.data.includes("bf857e0a")) return "题主不能提交候选回答；请解锁并采纳其他用户的回答";
      if (error.data.includes("27027c74")) return "问题已过期，无法操作";
      if (error.data.includes("d225fc1a")) return "问题已关闭，无法操作";
      if (error.data.includes("08c379a0")) return "合约执行异常：" + decodeRevertReason(error.data);
      return "合约执行异常，请检查调用参数或网络状态";
    }
    return "网络请求失败，请检查 RPC 连接或刷新页面";
  }
  return msg;
}

function decodeRevertReason(data) {
  try { const decoded = ethers.AbiCoder.defaultAbiCoder().decode(["string"], ethers.getBytes("0x" + data.slice(138))); return decoded[0]; } catch (_) { return ""; }
}

function App() {
  const [account, setAccount] = useState("");
  const [chainId, setChainId] = useState(null);
  const [wallets, setWallets] = useState([]);
  const [walletProvider, setWalletProvider] = useState(null);
  const [walletPickerOpen, setWalletPickerOpen] = useState(false);
  const [questions, setQuestions] = useState([]);
  const [details, setDetails] = useState({});
  const [answers, setAnswers] = useState({});
  const [discussion, setDiscussion] = useState({});
  const [config, setConfig] = useState(null);
  const [openId, setOpenId] = useState(null);
  const [loading, setLoading] = useState(false);
  const [pending, setPending] = useState("");
  const [notice, setNotice] = useState(null);
  const [title, setTitle] = useState("");
  const [content, setContent] = useState("");
  const [bounty, setBounty] = useState("0.01");
  const [answerDrafts, setAnswerDrafts] = useState({});
  const [discussionDrafts, setDiscussionDrafts] = useState({});
  const [priceDrafts, setPriceDrafts] = useState({});
  const [filter, setFilter] = useState("all");
  const [myAnswerIds, setMyAnswerIds] = useState(null);
  const [loadingMyAnswers, setLoadingMyAnswers] = useState(false);
  const [purchasedIds, setPurchasedIds] = useState(new Set());
  const [view, setView] = useState("list");
  const [detailId, setDetailId] = useState(null);
  const [page, setPage] = useState(1);
  const [detailLoading, setDetailLoading] = useState(false);

  const isDeployed = ethers.isAddress(deployment.address) && deployment.address !== ethers.ZeroAddress;
  const targetNetwork = NETWORKS[deployment.chainId] || NETWORKS[10143];
  const correctNetwork = chainId === null || chainId === deployment.chainId;
  const readProvider = useMemo(() => isDeployed ? new ethers.JsonRpcProvider(targetNetwork.rpcUrl, deployment.chainId, { staticNetwork: true }) : null, [isDeployed, targetNetwork.rpcUrl]);

  const readContract = useCallback(() => readProvider && new ethers.Contract(deployment.address, deployment.abi, readProvider), [readProvider]);

  const loadConfig = useCallback(async () => {
    const contract = readContract();
    if (!contract) return;
    try { setConfig(await contract.protocolConfig()); } catch (error) { setNotice({ type: "error", text: readableError(error) }); }
  }, [readContract]);

  const loadQuestions = useCallback(async () => {
    const contract = readContract();
    if (!contract) return;
    setLoading(true);
    try {
      const count = Number(await contract.questionCount());
      const ids = Array.from({ length: count }, (_, index) => count - index);
      const records = await Promise.all(ids.map((id) => contract.getQuestionSummary(id)));
      setQuestions(records);
    } catch (error) {
      setNotice({ type: "error", text: `读取链上问题失败：${readableError(error)}` });
    } finally { setLoading(false); }
  }, [readContract]);

  const loadMyAnswerIds = useCallback(async () => {
    if (!account || questions.length === 0) { setMyAnswerIds(null); return; }
    const contract = readContract();
    if (!contract) return;
    setLoadingMyAnswers(true);
    try {
      const results = await Promise.all(questions.map((q) => contract.answerIdByAuthor(Number(q.id), account)));
      setMyAnswerIds(new Set(questions.filter((_, i) => Number(results[i]) !== 0).map((q) => Number(q.id))));
    } catch (_) { setMyAnswerIds(null); }
    finally { setLoadingMyAnswers(false); }
  }, [account, questions, readContract]);

  useEffect(() => { loadQuestions(); loadConfig(); }, [loadQuestions, loadConfig]);
  useEffect(() => { loadMyAnswerIds(); }, [loadMyAnswerIds]);

  useEffect(() => {
    function addWallet(provider, info = {}) {
      if (!provider) return;
      const fallbackName = provider.isOkxWallet ? "OKX Wallet" : provider.isRabby ? "Rabby" : provider.isMetaMask ? "MetaMask" : "Injected Wallet";
      setWallets((current) => current.some((item) => item.provider === provider || (info.uuid && item.info.uuid === info.uuid)) ? current : [...current, { provider, info: { name: info.name || fallbackName, icon: info.icon || "", rdns: info.rdns || "", uuid: info.uuid || "" } }]);
    }

    const announce = (event) => addWallet(event.detail.provider, event.detail.info);
    window.addEventListener("eip6963:announceProvider", announce);
    window.dispatchEvent(new Event("eip6963:requestProvider"));

    const injected = window.ethereum?.providers || (window.ethereum ? [window.ethereum] : []);
    injected.forEach((provider) => addWallet(provider));
    return () => window.removeEventListener("eip6963:announceProvider", announce);
  }, []);

  useEffect(() => {
    if (!walletProvider) return undefined;
    const sync = async () => {
      const accounts = await walletProvider.request({ method: "eth_accounts" });
      const currentChain = await walletProvider.request({ method: "eth_chainId" });
      setAccount(accounts[0] || ""); setChainId(Number(currentChain));
    };
    const onAccounts = (items) => setAccount(items[0] || "");
    const onChain = (value) => setChainId(Number(value));
    sync(); walletProvider.on?.("accountsChanged", onAccounts); walletProvider.on?.("chainChanged", onChain);
    return () => { walletProvider.removeListener?.("accountsChanged", onAccounts); walletProvider.removeListener?.("chainChanged", onChain); };
  }, [walletProvider]);

  async function switchNetwork() {
    if (!walletProvider) { setWalletPickerOpen(true); return; }
    try {
      await walletProvider.request({ method: "wallet_switchEthereumChain", params: [{ chainId: targetNetwork.hexChainId }] });
    } catch (error) {
      if (error.code !== 4902) throw error;
      await walletProvider.request({ method: "wallet_addEthereumChain", params: [{ chainId: targetNetwork.hexChainId, chainName: targetNetwork.name, nativeCurrency: targetNetwork.currency, rpcUrls: [targetNetwork.rpcUrl], blockExplorerUrls: targetNetwork.explorerUrl ? [targetNetwork.explorerUrl] : [] }] });
    }
  }

  function connectWallet() {
    if (wallets.length === 0) return setNotice({ type: "error", text: "未检测到钱包，请安装 MetaMask 或 Rabby" });
    setWalletPickerOpen(true);
  }

  async function connectProvider(provider) {
    try {
      try { await provider.request({ method: "wallet_revokePermissions", params: [{ eth_accounts: {} }] }); } catch (_) { /* 部分钱包不支持，忽略 */ }
      const accounts = await provider.request({ method: "eth_requestAccounts" });
      setAccount(accounts[0]);
      const currentChain = Number(await provider.request({ method: "eth_chainId" }));
      setChainId(currentChain);
      if (currentChain !== deployment.chainId) {
        try {
          await provider.request({ method: "wallet_switchEthereumChain", params: [{ chainId: targetNetwork.hexChainId }] });
        } catch (error) {
          if (error.code !== 4902) throw error;
          await provider.request({ method: "wallet_addEthereumChain", params: [{ chainId: targetNetwork.hexChainId, chainName: targetNetwork.name, nativeCurrency: targetNetwork.currency, rpcUrls: [targetNetwork.rpcUrl], blockExplorerUrls: targetNetwork.explorerUrl ? [targetNetwork.explorerUrl] : [] }] });
        }
      }
    } catch (error) { setNotice({ type: "error", text: readableError(error) }); }
  }

  async function selectWallet(wallet) {
    setWalletProvider(wallet.provider); setWalletPickerOpen(false);
    await connectProvider(wallet.provider);
  }

  function disconnectWallet() {
    setWalletProvider(null);
    setAccount("");
    setChainId(null);
    setWalletPickerOpen(false);
    setDetails({});
    setAnswers({});
    setDiscussion({});
    setOpenId(null);
    setFilter("all");
    setMyAnswerIds(null);
    setPurchasedIds(new Set());
    setView("list");
    setDetailId(null);
    setPage(1);
  }

  const signerContract = useCallback(async () => {
    if (!walletProvider) throw new Error("请先选择钱包");
    const provider = new ethers.BrowserProvider(walletProvider);
    return new ethers.Contract(deployment.address, deployment.abi, await provider.getSigner());
  }, [walletProvider]);

  async function write(action, operation, success) {
    if (!account) { await connectWallet(); return false; }
    if (!correctNetwork) { try { await switchNetwork(); } catch (error) { setNotice({ type: "error", text: readableError(error) }); } return false; }
    try {
      setPending(action); setNotice({ type: "info", text: "请在钱包中确认交易" });
      const contract = await signerContract(); const tx = await operation(contract);
      setNotice({ type: "info", text: "交易已提交，等待区块确认" }); await tx.wait();
      setNotice({ type: "success", text: success }); await loadQuestions(); await loadConfig(); return true;
    } catch (error) { setNotice({ type: "error", text: readableError(error) }); return false; }
    finally { setPending(""); }
  }

  async function loadDetail(id, force = false) {
    if (!force && details[id]) return details[id];
    try {
      let contract = readContract();
      if (account && walletProvider) contract = await signerContract();
      const record = await contract.getQuestion(id);
      setDetails((current) => ({ ...current, [id]: record })); return record;
    } catch (error) {
      setNotice({ type: "error", text: `当前地址暂时不能查看正文：${readableError(error)}` }); return null;
    }
  }

  async function loadAnswers(id) {
    try {
      let contract = readContract(); if (account && walletProvider) contract = await signerContract();
      const records = await contract.getAnswers(id);
      setAnswers((current) => ({ ...current, [id]: records }));
    } catch (error) { setNotice({ type: "error", text: `回答尚未解锁或无访问权限：${readableError(error)}` }); }
  }

  async function loadDiscussion(id) {
    try {
      let contract = readContract(); if (account && walletProvider) contract = await signerContract();
      const records = await contract.getDiscussionPosts(id);
      setDiscussion((current) => ({ ...current, [id]: records }));
    } catch (error) { setNotice({ type: "error", text: `讨论读取失败：${readableError(error)}` }); }
  }

  async function openDetail(id) {
    setView("detail"); setDetailId(id); setDetailLoading(true);
    const q = questions.find((item) => Number(item.id) === id);
    if (!q) { setDetailLoading(false); return; }
    const status = Number(q.status);
    const detail = await loadDetail(id);
    const detailStatus = detail ? Number(detail.status) : status;
    if (detail?.answersUnlocked || detailStatus === 1) await loadAnswers(id);
    if (detailStatus === 1) await loadDiscussion(id);
    setDetailLoading(false);
  }

  function closeDetail() {
    setView("list"); setDetailId(null); setNotice(null);
  }

  async function submitQuestion(event) {
    event.preventDefault();
    if (!config || Number(bounty) < Number(ethers.formatEther(config.minimumBounty))) return setNotice({ type: "error", text: `最低悬赏为 ${formatMon(config?.minimumBounty)} MON` });
    const ok = await write("question", (contract) => contract.createQuestion(title.trim(), content.trim(), { value: ethers.parseEther(bounty) }), "问题已发布，悬赏已托管");
    if (ok) { setTitle(""); setContent(""); setBounty(formatMon(config.minimumBounty)); }
  }

  async function renewQuestion(id) {
    const summary = questions.find((item) => Number(item.id) === id);
    const ok = await write(`renew-${id}`, (contract) => contract.renewQuestion(id, { value: summary.renewalFee }), "问题已续费，等待期已延长");
    if (ok) await loadDetail(id, true);
  }
  async function withdrawQuestion(id) { await write(`withdraw-${id}`, (contract) => contract.withdrawQuestion(id), "问题已撤回，悬赏进入待提现余额"); }
  async function unlockAnswers(id) {
    const contract = readContract(); const fee = await contract.reviewFee(id);
    const confirmed = window.confirm(`确认解锁回答？\n\n费率：悬赏的 20%\n本次支付：${formatMon(fee)} MON\n该费用支付后不退还。`);
    if (!confirmed) return;
    const ok = await write(`unlock-${id}`, (signed) => signed.unlockAnswers(id, { value: fee }), "回答已解锁，查看费不退");
    if (ok) { await loadDetail(id, true); await loadAnswers(id); }
  }
  async function acceptAnswer(id, answerId) {
    const ok = await write(`accept-${answerId}`, (contract) => contract.acceptAnswer(id, answerId), "回答已采纳，问题已封存");
    if (ok) { await loadDetail(id, true); await loadAnswers(id); await loadDiscussion(id); }
  }
  async function submitAnswer(id) {
    const draft = answerDrafts[id]?.trim(); if (!draft) return;
    // Re-check the chain before writing: a stale list must never route a sealed reply to addAnswer.
    const latest = await readContract().getQuestionSummary(id);
    if (Number(latest.status) === 1) {
      const ok = await write(`discussion-${id}`, (contract) => contract.addDiscussionPost(id, draft), "讨论已发布");
      if (ok) { setAnswerDrafts((current) => ({ ...current, [id]: "" })); await loadDiscussion(id); }
      return;
    }
    if (Number(latest.status) !== 0) {
      setNotice({ type: "error", text: "问题已关闭，无法继续提交回答" });
      return;
    }
    const ok = await write(`answer-${id}`, (contract) => contract.addAnswer(id, draft), "回答已提交");
    if (ok) { setAnswerDrafts((current) => ({ ...current, [id]: "" })); await loadDetail(id, true); }
  }
  async function setPrice(id) {
    const value = priceDrafts[id]; if (value === undefined || Number(value) < 0) return;
    const ok = await write(`price-${id}`, (contract) => contract.setPrice(id, ethers.parseEther(value || "0")), "报价已更新");
    if (ok) await loadDetail(id, true);
  }
  async function setFree(id, value) {
    const ok = await write(`free-${id}`, (contract) => contract.setFreeAccess(id, value), value ? "已选择免费访问" : "已取消免费访问");
    if (ok) await loadDetail(id, true);
  }
  async function buyAccess(id) {
    const contract = readContract(); const price = await contract.effectivePrice(id);
    const confirmed = window.confirm(`确认购买永久访问权限？\n\n本次支付：${formatMon(price)} MON\n收入由题主和采纳者各得 50%。`);
    if (!confirmed) return;
    const ok = await write(`buy-${id}`, (signed) => signed.purchaseAccess(id, { value: price }), "已获得永久访问权限");
    if (ok) { setPurchasedIds((prev) => new Set(prev).add(id)); await loadDetail(id, true); await loadAnswers(id); await loadDiscussion(id); }
  }
  async function submitDiscussion(id) {
    const draft = discussionDrafts[id]?.trim(); if (!draft) return;
    const ok = await write(`discussion-${id}`, (contract) => contract.addDiscussionPost(id, draft), "讨论已发布");
    if (ok) { setDiscussionDrafts((current) => ({ ...current, [id]: "" })); await loadDiscussion(id); }
  }

  return (
    <div className="app-shell">
      <header className="topbar">
        <a className="brand" href="#top"><span className="brand-mark">M</span><span>Monad 问答站</span></a>
        <div className="wallet-area"><span className={`network-dot ${correctNetwork ? "online" : "wrong"}`} /><span className="network-name">{correctNetwork ? targetNetwork.name : "网络不匹配"}</span><button className="button secondary" onClick={correctNetwork ? connectWallet : switchNetwork}><Wallet size={17} />{account ? (correctNetwork ? shortAddress(account) : "切换网络") : "连接钱包"}</button></div>
      </header>
      <main id="top">
        {notice && <div className={`notice ${notice.type}`}>{notice.type === "info" ? <LoaderCircle className="spin" size={18} /> : notice.type === "success" ? <Check size={18} /> : <CircleAlert size={18} />}<span>{notice.text}</span><button onClick={() => setNotice(null)} aria-label="关闭通知">×</button></div>}
        {view === "list" ? <><section className="intro-band"><div><p className="eyebrow">COMMUNITY KNOWLEDGE · ON-CHAIN</p><h1>把问题写进 Monad，<br />让答案公开可验证。</h1></div><dl className="stats"><div><dt>{questions.length}</dt><dd>链上问题</dd></div><div><dt>{questions.reduce((sum, q) => sum + Number(q.answerCount), 0)}</dt><dd>社区回答</dd></div></dl></section>
        {!isDeployed && <div className="setup-banner"><CircleAlert size={20} /><div><strong>合约尚未部署</strong><span>请先运行部署命令。</span></div></div>}
        <section className="workspace">
          <aside className="ask-panel"><div className="section-heading"><span className="step-number">01</span><div><h2>发布问题</h2><p>悬赏将由合约托管</p></div></div><form onSubmit={submitQuestion}>
            <label htmlFor="title">标题</label><input id="title" value={title} onChange={(event) => setTitle(event.target.value)} maxLength={120} required placeholder="用一句话描述你的问题" />
            <label htmlFor="content">详细描述</label><textarea id="content" value={content} onChange={(event) => setContent(event.target.value)} maxLength={2000} rows={6} required placeholder="补充背景、尝试过的方法和期望结果" /><div className="field-meta"><span>{bytesLength(content)} bytes</span><span>最多 2000 bytes</span></div>
            <label htmlFor="bounty">悬赏金额（MON）</label><input id="bounty" type="number" min={config ? formatMon(config.minimumBounty) : "0.01"} step="0.001" value={bounty} onChange={(event) => setBounty(event.target.value)} required /><div className="field-meta"><span>最低 {config ? formatMon(config.minimumBounty) : "0.01"} MON</span><span>续费不退</span></div>
            <button className="button primary submit" disabled={!isDeployed || !title.trim() || !content.trim() || pending === "question"}>{pending === "question" ? <LoaderCircle className="spin" size={18} /> : <Plus size={18} />}{account ? "发布并支付悬赏" : "连接钱包并发布"}</button>
          </form></aside>
          <section className="feed"><div className="feed-header"><div className="section-heading"><span className="step-number">02</span><div><h2>链上问题</h2><p>摘要公开，正文按状态和权限读取</p></div></div><button className="icon-button" onClick={() => { loadQuestions(); loadConfig(); }} disabled={loading} title="刷新链上数据"><RefreshCw className={loading ? "spin" : ""} size={18} /></button></div>
            {account && <div className="filter-tabs"><button className={`filter-tab ${filter === "all" ? "active" : ""}`} onClick={() => { setFilter("all"); setPage(1); }}>全部</button><button className={`filter-tab ${filter === "mine" ? "active" : ""}`} onClick={() => { setFilter("mine"); setPage(1); }}>我的提问</button><button className={`filter-tab ${filter === "myAnswers" ? "active" : ""}`} onClick={() => { setFilter("myAnswers"); setPage(1); if (!myAnswerIds) loadMyAnswerIds(); }} disabled={loadingMyAnswers}>{loadingMyAnswers ? "加载中" : "我的回答"}</button></div>}
            {loading && <div className="empty-state"><LoaderCircle className="spin" />正在读取区块链...</div>}
            {!loading && questions.length === 0 && <div className="empty-state"><MessageCircle />还没有问题，发布第一个吧。</div>}
            {!loading && questions.length > 0 && (() => {
              let filtered = filter === "mine" ? questions.filter((q) => q.asker.toLowerCase() === account?.toLowerCase()) : filter === "myAnswers" && myAnswerIds ? questions.filter((q) => myAnswerIds.has(Number(q.id))) : questions;
              filtered = filtered.filter((q) => Number(q.status) !== 2 || (account && q.asker.toLowerCase() === account.toLowerCase()));
              if (filtered.length === 0) return <div className="empty-state"><MessageCircle />{filter === "mine" ? "你还没有发布过问题" : filter === "myAnswers" ? "你还没有回答过问题" : "没有可显示的问题"}</div>;
              const totalPages = Math.ceil(filtered.length / PAGE_SIZE);
              const paged = filtered.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);
              return <><div className="question-list">{paged.map((summary) => {
                const id = Number(summary.id); const status = Number(summary.status);
                return <article className="question-card clickable" key={id} onClick={() => openDetail(id)}><div className="question-meta"><span className="question-id">#{id}</span><span>{shortAddress(summary.asker)}</span><span className={status === 1 ? "solved" : status === 2 ? "withdrawn" : ""}>{status === 1 ? <><Check size={13} />已封存</> : status === 2 ? <><XCircle size={13} />已撤回</> : <><Clock3 size={13} />{Number(summary.expiresAt) * 1000 < Date.now() ? "已过期" : "开放中"}</>}</span><span>{Number(summary.answerCount)} 个回答</span></div><h3>{summary.title}</h3><div className="question-content"><Coins size={15} />悬赏 {formatMon(summary.bounty)} MON {status === 1 && summary.accessPrice > 0n && <>· 访问 {formatMon(summary.accessPrice)} MON</>}</div><button className="answers-toggle" onClick={(e) => { e.stopPropagation(); openDetail(id); }}><MessageCircle size={16} />查看详情<span>→</span></button></article>;
              })}</div>
              {totalPages > 1 && <div className="pagination"><button disabled={page <= 1} onClick={() => setPage(page - 1)}>上一页</button><span className="page-info">{page} / {totalPages}</span><button disabled={page >= totalPages} onClick={() => setPage(page + 1)}>下一页</button></div>}
              </>;
            })()}
          </section>
        </section></> : <>{detailId && (() => {
          const summary = questions.find((q) => Number(q.id) === detailId);
          if (!summary) return <div className="empty-state">问题未找到</div>;
          const sId = Number(summary.id); const sStatus = Number(summary.status); const sDetail = details[sId];
          const isAsker = account && summary.asker.toLowerCase() === account.toLowerCase();
          return <div className="detail-page"><button className="back-link" onClick={closeDetail}>← 返回列表</button>
            <article className="detail-card">
              <div className="question-meta"><span className="question-id">#{sId}</span><span>{shortAddress(summary.asker)}</span><span className={sStatus === 1 ? "solved" : sStatus === 2 ? "withdrawn" : ""}>{sStatus === 1 ? <><Check size={13} />已封存</> : sStatus === 2 ? <><XCircle size={13} />已撤回</> : <><Clock3 size={13} />{Number(summary.expiresAt) * 1000 < Date.now() ? "已过期" : "开放中"}</>}</span><span>{Number(summary.answerCount)} 个回答</span></div>
              <h1 className="detail-title">{summary.title}</h1>
              <div className="question-content"><Coins size={15} />悬赏 {formatMon(summary.bounty)} MON {sStatus === 1 && summary.accessPrice > 0n && <>· 访问 {formatMon(summary.accessPrice)} MON</>}</div>
              {detailLoading ? <div className="empty-state"><LoaderCircle className="spin" />加载中...</div> : <QuestionDetail id={sId} summary={summary} detail={sDetail} isAsker={isAsker} hasAnswered={Boolean(myAnswerIds?.has(sId))} account={account} config={config} purchased={purchasedIds.has(sId)} answers={answers[sId] || []} discussion={discussion[sId] || []} pending={pending} answerDraft={answerDrafts[sId] || ""} discussionDraft={discussionDrafts[sId] || ""} priceDraft={priceDrafts[sId] ?? ""} setAnswerDraft={(v) => setAnswerDrafts((c) => ({ ...c, [sId]: v }))} setDiscussionDraft={(v) => setDiscussionDrafts((c) => ({ ...c, [sId]: v }))} setPriceDraft={(v) => setPriceDrafts((c) => ({ ...c, [sId]: v }))} onAnswer={() => submitAnswer(sId)} onUnlock={() => unlockAnswers(sId)} onRenew={() => renewQuestion(sId)} onWithdraw={() => withdrawQuestion(sId)} onAccept={(answerId) => acceptAnswer(sId, answerId)} onPrice={() => setPrice(sId)} onFree={setFree} onBuy={() => buyAccess(sId)} onDiscussion={() => submitDiscussion(sId)} />}
            </article>
          </div>;
        })()}</>}
      </main>
      {walletPickerOpen && (
        <div className="modal-backdrop" role="presentation" onMouseDown={() => setWalletPickerOpen(false)}>
          <div className="wallet-modal" role="dialog" aria-modal="true" aria-label="钱包" onMouseDown={(event) => event.stopPropagation()}>
            <div className="modal-header">
              <div>
                <h2>{account ? "切换或断开钱包" : "选择钱包"}</h2>
                <p>{account ? "已连接 " + shortAddress(account) + "，可切换其他钱包或断开" : "选择一个钱包开始使用"}</p>
              </div>
              <button className="icon-button" onClick={() => setWalletPickerOpen(false)} aria-label="关闭"><XCircle size={19} /></button>
            </div>
            <div className="wallet-list">
              {wallets.map((wallet, index) => (
                <button key={wallet.info.uuid || (wallet.info.name + "-" + index)} onClick={() => selectWallet(wallet)}>
                  {wallet.info.icon ? <img src={wallet.info.icon} alt="" /> : <Wallet size={22} />}
                  <span><strong>{wallet.info.name}</strong><small>{wallet.info.rdns || "浏览器扩展钱包"}</small></span>
                </button>
              ))}
            </div>
            {account && (
              <button className="button secondary disconnect-wallet" onClick={disconnectWallet}>
                <XCircle size={17} />断开钱包连接
              </button>
            )}
          </div>
        </div>
      )}
      <footer><span>QAForum MVP</span><span>Contract {isDeployed ? shortAddress(deployment.address) : "not deployed"}</span></footer>
    </div>
  );
}

function QuestionDetail({ id, summary, detail, isAsker, hasAnswered, account, config, purchased, answers, discussion, pending, answerDraft, discussionDraft, priceDraft, setAnswerDraft, setDiscussionDraft, setPriceDraft, onAnswer, onUnlock, onRenew, onWithdraw, onAccept, onPrice, onFree, onBuy, onDiscussion }) {
  const status = detail ? Number(detail.status) : Number(summary.status); const expired = Number(summary.expiresAt) * 1000 < Date.now(); const answerer = detail && detail.acceptedAnswerId > 0n ? answers.find((item) => Number(item.id) === Number(detail.acceptedAnswerId))?.author : ""; const isCoOwner = isAsker || (account && answerer && answerer.toLowerCase() === account.toLowerCase()); const canDiscuss = isCoOwner || summary.accessPrice === 0n || purchased;
  return <div className="answers-section">
    {!detail && <div className="detail-locked"><LockKeyhole size={18} />{expired ? "问题已过期，续费后可重新查看" : "当前地址没有正文访问权限"}</div>}
    {status === 0 && isAsker && <div className="action-row">{detail && !detail.answersUnlocked && Number(detail.answerCount) > 0 && <button className="button primary" disabled={pending.startsWith("unlock-")} onClick={onUnlock}><Coins size={16} />支付 {formatMon(detail.bounty * detail.reviewFeeBps / 10000n)} MON 解锁回答</button>}<button className="button secondary" disabled={pending.startsWith("renew-")} onClick={onRenew}><RefreshCw size={16} />续费 {formatMon(summary.renewalFee)} MON</button><button className="button secondary" disabled={pending.startsWith("withdraw-")} onClick={onWithdraw}><XCircle size={16} />撤回问题</button></div>}
    {status === 1 && !detail && summary.accessPrice > 0n && <div className="sealed-tools"><span><LockKeyhole size={16} />此问答需要购买访问权限</span><button className="button primary" onClick={onBuy}><Coins size={16} />支付 {formatMon(summary.accessPrice)} MON 永久访问</button></div>}
    {detail && <p className="question-content detail-content">{detail.content}</p>}
      {status === 0 && !expired && <><div className="discussion-header"><MessageCircle size={16} /><strong>候选回答</strong><span>每个非题主地址只能提交一个，题主采纳后进入自由讨论</span></div>{detail && detail.answersUnlocked ? <div className="answer-list">{answers.map((answer) => <div className={`answer ${answer.isAccepted ? "accepted" : ""}`} key={Number(answer.id)}><div className="answer-meta"><span>{shortAddress(answer.author)} · {formatTime(answer.createdAt)}</span>{answer.isAccepted && <strong><Check size={14} />已采纳</strong>}</div><p>{answer.content}</p>{isAsker && !detail.acceptedAnswerId && <button className="accept-button" onClick={() => onAccept(answer.id)}><Check size={15} />采纳此回答并封存</button>}</div>)}</div> : <div className="detail-locked"><LockKeyhole size={17} />已有 {Number(summary.answerCount)} 个候选回答，题主支付解锁费后可查看并采纳</div>}{isAsker ? <div className="detail-locked"><LockKeyhole size={17} />你是题主：请解锁并采纳候选回答；采纳后可在讨论区多次发言</div> : hasAnswered ? <div className="detail-locked"><Check size={17} />你已提交候选回答；等待题主采纳后可在讨论区多次发言</div> : <div className="answer-form"><div className="answer-input-wrap"><textarea rows={3} maxLength={2000} value={answerDraft} onChange={(event) => setAnswerDraft(event.target.value)} placeholder={`提交候选回答，至少 ${detail?.minimumAnswerBytes || config?.minimumAnswerBytes || 30} bytes`} /><div className="field-meta"><span>{bytesLength(answerDraft)} bytes</span><span>每个地址仅一个候选回答</span></div></div><button className="button primary" disabled={!answerDraft.trim() || bytesLength(answerDraft) < (detail?.minimumAnswerBytes || config?.minimumAnswerBytes || 30) || pending.startsWith("answer-")} onClick={onAnswer}><MessageCircle size={17} />提交候选回答</button></div>}</>}
      {status === 1 && <><div className="sealed-tools"><span><LockKeyhole size={16} />已封存 · 采纳前内容已固定</span>{summary.accessPrice > 0n && !isCoOwner && <button className="button primary" onClick={onBuy}><Coins size={16} />支付 {formatMon(summary.accessPrice)} MON 解锁正文与讨论</button>}</div>{isCoOwner && <div className="pricing-panel"><div><strong><Settings2 size={16} />共同定价</strong><p>任一方选择免费，最终价格为 0；双方报价后取平均。</p></div><div className="price-controls"><input type="number" min="0" step="0.001" value={priceDraft} onChange={(event) => setPriceDraft(event.target.value)} placeholder="MON" /><button className="accept-button" onClick={onPrice}>更新报价</button><button className="accept-button" onClick={() => onFree(id, true)}>设为免费</button><button className="accept-button" onClick={() => onFree(id, false)}>取消免费</button></div></div>}{(canDiscuss || answers.length > 0) && <div className="discussion-section"> <div className="discussion-header"><MessageCircle size={16} /><strong>讨论区</strong><span>封存后可在此自由讨论</span></div>{discussion.map((post) => <div className="answer" key={Number(post.id)}><div className="answer-meta"><span>{shortAddress(post.author)} · {formatTime(post.createdAt)}</span></div><p>{post.content}</p></div>)}<div className="discussion-form"><textarea rows={3} maxLength={2000} value={discussionDraft} onChange={(event) => setDiscussionDraft(event.target.value)} placeholder="在此自由讨论，可多次发言" /><button className="button discussion-submit" disabled={!discussionDraft.trim() || pending.startsWith("discussion-")} onClick={onDiscussion}><MessageCircle size={17} />发布讨论</button></div></div>}</>}
  </div>;
}

export default App;
