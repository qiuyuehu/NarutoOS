package fixture
{
    public final class RemainingCases
    {
        private static const INVALID:String = "abort:无法读取当前剩余题数。";
        private static const NINE:String = "select 9.Teste?,submit 9.Teste?";
        private static const TEN:String = "select 10.Teste ninja?,submit 10.Teste ninja?";
        private static const STEP:String = "忍者测验 10/10";

        public static function append(cases:Array, br:Boolean, probe:Boolean):void
        {
            var inputs:Array = [
                { label:"CN fullwidth zero", left:"剩余题目 ： 0", value:0 },
                { label:"CN narrow colon and spaces", left:"剩余题目:  3", value:3 },
                { label:"PT zero", left:"Perguntas restantes: 0", value:0 },
                { label:"PT mixed case and spaces", left:"pErGuNtAs ReSTanTes :  4", value:4 },
                { label:"missing counter", left:null, value:-1 },
                { label:"blank counter", left:"    ", value:-1 },
                { label:"unrelated digits", left:"10/10 Perguntas restantes: ?", value:-1 }
            ];
            for each (var input:Object in inputs)
            {
                var invalid:Boolean = input.value < 0;
                input.clicks = invalid ? "" : TEN;
                input.report = invalid ? "" : STEP;
                if (invalid && (!br || probe)) input.finish = INVALID;
                if (invalid && br)
                {
                    input.wait = true;
                    if (probe) input.duration = 2200;
                }
            }
            if (!probe)
            {
                inputs.push(
                    { label:br ? "recovers, ignores repeated notifications and finishes on question ten"
                               : "ignores repeated notifications and finishes on question ten",
                        left:br ? null : "剩余题目：1", html:"9.Teste?", advance:true, wait:br, duration:2500,
                        clicks:NINE + "," + TEN + ",claim,close", report:"忍者测验 9/10," + STEP,
                        finish:"complete:忍者测验已完成。" },
                    { label:"aborts when the selected panel leaves the stage",
                        detach:true, clicks:"select 10.Teste ninja?", report:STEP, finish:"abort:测验界面已关闭。" },
                    { label:"cancel drops the pending submit and late events from the old panel",
                        cancel:true, html:"9.Teste?", clicks:"select 9.Teste?," + TEN, report:"忍者测验 9/10," + STEP,
                        duration:1200 },
                    { label:"HUD rebuild remembers a pending submission only on its original panel",
                        rebuild:true, clicks:TEN + "," + TEN, report:STEP + "," + STEP + "," + STEP, duration:1800 }
                );
            }
            for each (var test:Object in inputs)
            {
                test.label = (br ? "BR " : "CN ") + test.label;
                test.name = br ? "baseBox41" : "QuizPanel";
                test.br = br;
                test.opening = "already";
                test.routes = 0;
                cases.push(test);
            }
        }
    }
}
