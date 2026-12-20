// SPDX-License-Identifier: AGPL-3.0-only
pragma solidity 0.8.28;

import {AuspexSigns} from "../AuspexSigns.sol";

interface Vm {
    function prank(address) external;
    function expectRevert(bytes calldata) external;
}

// Run: forge test --root contracts
contract AuspexSignsTest {
    Vm constant vm = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));
    AuspexSigns c;

    // Sign 2488 and its two neighbours in anchor 33, as served at https://auspexagent.com/v1/anchors/33
    bytes constant TEXT = "AUSPEX-SIGN1\nid=2488\nkind=trading_contract\nat=2026-12-16T17:46:04.404Z\ntoken_key=hoodeth:has\nticker=\nref=block 139680838\nsource_url=https://robinhoodchain.blockscout.com/token/0x4cb1967bf60deeb4be4d3274dc319958eff2f0aa?a=0x51c72848c68a965f66fa7a88855f9f7784502a7f\nnote=Trading contract 0x51c7\xe2\x80\xa62a7f holds this token for the first time";
    bytes32 constant S1 = 0x48704b230270c376774d2b305124fd3c435c7d31cb271f3045dbcaff02866439;
    bytes32 constant S2 = 0x74d2e5a597c6029caa736205919cbcbea79b75d4c554cb5f4b5fe1588ed2d489;
    bytes32 constant ROOT = 0xd6a9a7469edf7765fda8d9710a8dd5375567a83553a5978a86fa974e9ad34e9e;

    function setUp() public {
        c = new AuspexSigns();
        store(33, ROOT);
    }

    function store(uint256 id, bytes32 r) internal {
        (uint256[] memory i, bytes32[] memory h) = one(id, r);
        c.store(i, h);
    }

    function one(uint256 id, bytes32 r) internal pure returns (uint256[] memory i, bytes32[] memory h) {
        i = new uint256[](1);
        h = new bytes32[](1);
        (i[0], h[0]) = (id, r);
    }

    function proof() internal pure returns (bytes32[] memory p) {
        p = new bytes32[](2);
        (p[0], p[1]) = (S1, S2);
    }

    function pair(bytes32 a, bytes32 b) internal pure returns (bytes32) {
        return a < b ? sha256(abi.encodePacked(a, b)) : sha256(abi.encodePacked(b, a));
    }

    function test_realSignIsTrue() public view {
        require(c.verify(33, TEXT, proof()));
    }

    function test_wrongAnchorOrProofIsFalse() public view {
        require(!c.verify(34, TEXT, proof()));
        require(!c.verify(33, TEXT, new bytes32[](0)));
        bytes32[] memory p = proof();
        (p[0], p[1]) = (p[1], p[0]);
        require(!c.verify(33, TEXT, p));
    }

    function testFuzz_anyChangedByteIsFalse(uint256 at, uint8 by) public view {
        bytes memory t = TEXT;
        at %= t.length;
        if (by == 0) by = 1;
        t[at] = bytes1(uint8(t[at]) ^ by);
        require(!c.verify(33, t, proof()));
    }

    function test_singleSignAnchor() public {
        store(40, sha256(TEXT));
        require(c.verify(40, TEXT, new bytes32[](0)));
    }

    // The hash of a tree's inner node is sha256 of 64 bytes; passing those bytes as a sign must fail.
    function test_innerNodeIsNotASign() public {
        bytes32 a = bytes32(abi.encodePacked("AUSPEX-SIGN1\nid=9\n", bytes13(0)));
        bytes32 b = bytes32(type(uint256).max);
        store(41, pair(a, b));
        require(!c.verify(41, abi.encodePacked(a, b), new bytes32[](0)));
    }

    // Why the contract keeps its own roots: a visitor can submit sha256(made-up sign) as a seal commit. Against the
    // root that mixes seals and signs the made-up sign passes; against the root over signs alone it does not.
    function test_madeUpSignSubmittedAsSeal() public {
        bytes memory made = "AUSPEX-SIGN1\nid=999999\nkind=listing\nat=2026-12-20T00:00:00Z\ntoken_key=hoodeth:fake\nticker=FAKE\n";
        bytes32 real = sha256(TEXT);
        bytes32[] memory p = new bytes32[](1);
        p[0] = real;
        store(50, pair(sha256(made), real));
        require(c.verify(50, made, p), "a mixed root is unsafe");
        store(51, real);
        require(!c.verify(51, made, p) && !c.verify(51, made, new bytes32[](0)));
        require(c.verify(51, TEXT, new bytes32[](0)));
    }

    function test_onlySignerStores() public {
        (uint256[] memory i, bytes32[] memory h) = one(60, ROOT);
        vm.prank(address(0xBEEF));
        vm.expectRevert(abi.encodeWithSelector(AuspexSigns.NotSigner.selector));
        c.store(i, h);
        require(c.signsRoot(60) == 0 && c.signer() == address(this));
    }

    function test_rootNeverChanges() public {
        (uint256[] memory i, bytes32[] memory h) = one(33, S1);
        vm.expectRevert(abi.encodeWithSelector(AuspexSigns.AlreadyStored.selector, 33));
        c.store(i, h);
        require(c.signsRoot(33) == ROOT);
    }

    function test_badInputReverts() public {
        (uint256[] memory i, bytes32[] memory h) = one(61, 0);
        vm.expectRevert(abi.encodeWithSelector(AuspexSigns.BadInput.selector));
        c.store(i, h);
        vm.expectRevert(abi.encodeWithSelector(AuspexSigns.BadInput.selector));
        c.store(i, new bytes32[](2));
        vm.expectRevert(abi.encodeWithSelector(AuspexSigns.BadInput.selector));
        c.store(new uint256[](0), new bytes32[](0));
    }
}
